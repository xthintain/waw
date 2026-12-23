// Real-sidecar tests for the native shell job primitive. The TS runner is the
// reference; these tests focus on the lifecycle the Rust side must preserve:
// output, detach, explicit kill and abort.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { spawnShellJob } from '../../agent/run-shell.js'
import { WawTools, resolveWawToolsBinary } from './waw-tools.js'
import { NativeShellJob, WawToolsShellJobs } from './native-shell-job.js'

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

describe.skipIf(!binary || !jobs?.available())('NativeShellJob', () => {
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

function emptyPoll(overrides: Record<string, unknown> = {}) {
  return {
    stdout: '',
    stderr: '',
    exitCode: null,
    timedOut: false,
    truncated: false,
    settled: false,
    tail: { stdout: '', stderr: '', truncated: false },
    out: [],
    err: [],
    outReset: false,
    errReset: false,
    totalOut: 0,
    totalErr: 0,
    ...overrides,
  }
}

describe('NativeShellJob cursor and poll resilience', () => {
  it('keeps outSince/errSince monotonic across outReset/errReset evictions', async () => {
    const outSinceCalls: number[] = []
    const errSinceCalls: number[] = []
    let pollCount = 0
    const mockTools = {
      request: vi.fn(async (method: string, params: Record<string, unknown>) => {
        if (method === 'shell.start') return { id: 'job-reset', pid: 123 }
        if (method === 'shell.poll') {
          outSinceCalls.push(Number(params.outSince))
          errSinceCalls.push(Number(params.errSince))
          pollCount += 1
          if (pollCount === 1) {
            return emptyPoll({
              outReset: true,
              out: [
                { o: 100, d: Buffer.from('abc', 'utf8').toString('base64') },
                { o: 103, d: Buffer.from('def', 'utf8').toString('base64') },
              ],
              totalOut: 106,
              errReset: true,
              err: [{ o: 50, d: Buffer.from('e1', 'utf8').toString('base64') }],
              totalErr: 52,
            })
          }
          if (pollCount === 2) {
            return emptyPoll({
              outReset: true,
              out: [],
              totalOut: 200,
              errReset: true,
              err: [],
              totalErr: 80,
            })
          }
          return emptyPoll({
            settled: true,
            exitCode: 0,
            stdout: 'done',
            totalOut: 200,
            totalErr: 80,
          })
        }
        throw new Error(`unexpected method: ${method}`)
      }),
    } as unknown as WawTools

    const outChunks: string[] = []
    const errChunks: string[] = []
    const job = new NativeShellJob(mockTools, { command: 'echo hi', cwd: root, onDeadline: 'none' })
    job.onOutput((stream, chunk) => {
      if (stream === 'out') outChunks.push(chunk.toString('utf8'))
      else errChunks.push(chunk.toString('utf8'))
    })

    const result = await job.done
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toBe('done')
    expect(outSinceCalls).toEqual([0, 106, 200])
    expect(errSinceCalls).toEqual([0, 52, 80])
    expect(outChunks.join('')).toBe('abcdef')
    expect(errChunks.join('')).toBe('e1')
  })

  it('recovers from transient shell.poll errors before reaching ceiling', async () => {
    let pollCount = 0
    const mockTools = {
      request: vi.fn(async (method: string) => {
        if (method === 'shell.start') return { id: 'job-recover', pid: 456 }
        if (method === 'shell.poll') {
          pollCount += 1
          if (pollCount <= 2) throw new Error('transient timeout')
          return emptyPoll({
            settled: true,
            exitCode: 0,
            stdout: 'recovered\n',
          })
        }
        throw new Error(`unexpected method: ${method}`)
      }),
    } as unknown as WawTools

    const job = new NativeShellJob(mockTools, { command: 'echo ok', cwd: root, onDeadline: 'none' })
    const result = await job.done
    expect(pollCount).toBe(3)
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toBe('recovered\n')
    expect(result.stderr).toBe('')
  })

  it('settles with error after 5 consecutive shell.poll failures', async () => {
    let pollCount = 0
    const mockTools = {
      request: vi.fn(async (method: string) => {
        if (method === 'shell.start') return { id: 'job-fail', pid: 789 }
        if (method === 'shell.poll') {
          pollCount += 1
          throw new Error(`transient timeout #${pollCount}`)
        }
        throw new Error(`unexpected method: ${method}`)
      }),
    } as unknown as WawTools

    const job = new NativeShellJob(mockTools, { command: 'sleep 1', cwd: root, onDeadline: 'none' })
    const result = await job.done
    expect(pollCount).toBe(5)
    expect(result).toEqual({
      stdout: '',
      stderr: 'transient timeout #5',
      exitCode: 1,
      timedOut: false,
      truncated: false,
    })
  })

  it('settles immediately on fatal shell.poll errors', async () => {
    let pollCount = 0
    const mockTools = {
      request: vi.fn(async (method: string) => {
        if (method === 'shell.start') return { id: 'job-fatal', pid: 999 }
        if (method === 'shell.poll') {
          pollCount += 1
          throw new Error('unknown shell job: job-fatal')
        }
        throw new Error(`unexpected method: ${method}`)
      }),
    } as unknown as WawTools

    const job = new NativeShellJob(mockTools, { command: 'sleep 1', cwd: root, onDeadline: 'none' })
    const result = await job.done
    expect(pollCount).toBe(1)
    expect(result).toEqual({
      stdout: '',
      stderr: 'unknown shell job: job-fatal',
      exitCode: 1,
      timedOut: false,
      truncated: false,
    })
  })
})
