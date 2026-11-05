import { describe, expect, it } from 'vitest'
import { isWatchCommand, spawnShellJob } from './run-shell.js'

const posix = it.runIf(process.platform !== 'win32')

/** Poll until `cond` holds — the job resolves on its own time, not ours. */
async function until(cond: () => boolean, ms = 8_000): Promise<void> {
  const started = Date.now()
  while (!cond()) {
    if (Date.now() - started > ms) throw new Error('condition not reached in time')
    await new Promise((r) => setTimeout(r, 25))
  }
}

describe('spawnShellJob', () => {
  it('settles exactly like runShell did', async () => {
    const job = spawnShellJob({
      command: process.platform === 'win32' ? 'Write-Output hi' : 'echo hi',
      timeoutMs: 10_000,
    })
    const r = await job.done
    expect(r.stdout).toContain('hi')
    expect(r.exitCode).toBe(0)
    expect(job.settled).toBe(true)
  }, 15_000)

  posix('detach stops the wait but not the process', async () => {
    const job = spawnShellJob({ command: 'printf first; sleep 1; printf second', onDeadline: 'none' })
    await until(() => job.tail().stdout.includes('first'))
    job.detach('requested')
    // The conversation is released immediately…
    const foreground = await job.foreground
    expect(foreground.exitCode).toBeNull()
    expect(job.detached).toBe(true)
    // …while the process keeps running and still reports its real ending.
    const settled = await job.done
    expect(settled.stdout).toContain('second')
    expect(settled.exitCode).toBe(0)
  }, 15_000)

  posix('the deadline can detach instead of killing', async () => {
    const job = spawnShellJob({ command: 'sleep 1; echo done', timeoutMs: 200, onDeadline: 'detach' })
    const settled = await job.done
    expect(settled.exitCode).toBe(0)
    expect(settled.stdout).toContain('done')
    expect(settled.timedOut).toBe(false)
    expect(job.detached).toBe(true)
  }, 15_000)

  posix('the default deadline still kills', async () => {
    const job = spawnShellJob({ command: 'sleep 5', timeoutMs: 200 })
    const r = await job.done
    expect(r.timedOut).toBe(true)
    expect(r.exitCode).not.toBe(0)
  }, 15_000)

  posix('an abort before detach kills the shell', async () => {
    const controller = new AbortController()
    const job = spawnShellJob({ command: 'sleep 5', onDeadline: 'none', signal: controller.signal })
    setTimeout(() => controller.abort(), 150)
    const r = await job.done
    expect(r.timedOut).toBe(true)
  }, 15_000)

  posix('an abort after detach leaves the job alone', async () => {
    const controller = new AbortController()
    const job = spawnShellJob({
      command: 'sleep 1; printf survived',
      onDeadline: 'none',
      signal: controller.signal,
    })
    job.detach('requested')
    controller.abort()
    const r = await job.done
    expect(r.stdout).toContain('survived')
    expect(r.exitCode).toBe(0)
  }, 15_000)

  posix('tail follows the newest output while the job runs', async () => {
    const job = spawnShellJob({ command: 'printf a; sleep 0.3; printf b', onDeadline: 'none' })
    await until(() => job.tail().stdout.includes('a'))
    const early = job.tail()
    expect(early.stdout).not.toContain('b')
    await job.done
    expect(job.tail().stdout).toContain('b')
  }, 15_000)

  posix('a trailing & keeps the old launcher behaviour', async () => {
    const job = spawnShellJob({ command: 'sleep 5 &', timeoutMs: 150 })
    const r = await job.foreground
    expect(r.exitCode).toBeNull()
    expect(r.timedOut).toBe(true)
  }, 15_000)

  it('a finite sleep is not a watch command', () => {
    // Treating `sleep` as a follower gave `sleep 180` a 5s budget, which is the
    // one shape the foreground-budget feature exists for.
    expect(isWatchCommand('sleep 180')).toBe(false)
    expect(isWatchCommand('pnpm dev')).toBe(true)
    expect(isWatchCommand('tail -f app.log')).toBe(true)
  })
})
