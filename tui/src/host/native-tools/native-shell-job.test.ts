// Real-sidecar tests for the native shell job primitive. The TS runner is the
// reference; these tests focus on the lifecycle the Rust side must preserve:
// output, detach, explicit kill and abort.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { spawnShellJob } from '../../agent/run-shell.js'
import { WawTools, resolveWawToolsBinary } from './waw-tools.js'
import { WawToolsShellJobs } from './native-shell-job.js'

const binary = resolveWawToolsBinary()
const root = mkdtempSync(join(tmpdir(), 'waw-native-shell-'))
const client = binary ? new WawTools(binary) : null
const jobs = client ? new WawToolsShellJobs(client) : null

afterAll(() => {
  client?.close()
  rmSync(root, { recursive: true, force: true })
})

async function until(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const until = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > until) throw new Error('timed out waiting for condition')
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

describe.skipIf(!binary || !jobs)('NativeShellJob', () => {
  it('runs a command and returns the same shape as the TS runner', async () => {
    const command = "printf 'out\\n'; printf 'err\\n' >&2; exit 3"
    const native = jobs!.spawn({ command, cwd: root, onDeadline: 'none' })
    const reference = spawnShellJob({ command, cwd: root, onDeadline: 'none' })
    const [rust, ts] = await Promise.all([native.done, reference.done])
    expect(rust.stdout).toBe(ts.stdout)
    expect(rust.stderr).toBe(ts.stderr)
    expect(rust.exitCode).toBe(3)
    expect(rust.timedOut).toBe(false)
  })

  it('detaches without killing the process and keeps streaming', async () => {
    const chunks: string[] = []
    const job = jobs!.spawn({
      command: "printf 'first\\n'; sleep 0.35; printf 'second\\n'",
      cwd: root,
      onDeadline: 'none',
    })
    job.onOutput((_stream, chunk) => chunks.push(chunk.toString('utf8')))
    await until(() => job.tail().stdout.includes('first'))
    job.detach('deadline')
    const foreground = await job.foreground
    expect(foreground.exitCode).toBeNull()
    expect(foreground.stdout).toContain('first')
    const settled = await job.done
    expect(settled.exitCode).toBe(0)
    expect(settled.stdout).toContain('second')
    expect(chunks.join('')).toContain('second')
  })

  it('aborts the shell and settles with timedOut', async () => {
    const controller = new AbortController()
    const job = jobs!.spawn({
      command: 'sleep 5',
      cwd: root,
      onDeadline: 'none',
      signal: controller.signal,
    })
    await until(() => job.pid != null)
    const started = Date.now()
    controller.abort()
    const result = await job.done
    expect(result.timedOut).toBe(true)
    expect(Date.now() - started).toBeLessThan(3_000)
  })

  it('passes the proxy environment to the child', async () => {
    const job = jobs!.spawn({
      command: 'printf "%s" "$HTTP_PROXY"',
      cwd: root,
      env: { HTTP_PROXY: 'http://127.0.0.1:7890' },
      onDeadline: 'none',
    })
    const result = await job.done
    expect(result.stdout).toBe('http://127.0.0.1:7890')
  })

  it('kills a task-killed job and keeps other jobs alive', async () => {
    const first = jobs!.spawn({ command: 'sleep 5', cwd: root, onDeadline: 'none' })
    const second = jobs!.spawn({ command: "printf 'alive'", cwd: root, onDeadline: 'none' })
    first.kill('task-kill')
    await first.done
    expect((await second.done).stdout).toBe('alive')
  })
})
