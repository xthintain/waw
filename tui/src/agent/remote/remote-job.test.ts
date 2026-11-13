import { describe, expect, it } from 'vitest'
import { RemoteShellJob, type RemoteJobPort } from './remote-job.js'

function port(script: Array<Partial<Awaited<ReturnType<RemoteJobPort['jobOutput']>>>>) {
  const steps = [...script]
  let killed = false
  return {
    killed: () => killed,
    async jobOutput() {
      const next = steps.shift()
      return {
        stdout: '',
        stderr: '',
        outNext: 0,
        errNext: 0,
        state: 'running' as const,
        exitCode: 0,
        ...next,
      }
    },
    async jobKill() {
      killed = true
    },
  }
}

describe('RemoteShellJob', () => {
  it('accumulates output across polls and settles like a local job', async () => {
    const p = port([
      { stdout: 'first\n', outNext: 6, state: 'running' },
      { stdout: 'second\n', outNext: 13, state: 'done', exitCode: 0 },
    ])
    const job = new RemoteShellJob(p, { jobId: 'job-1', pid: 7 })
    const result = await job.done
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toBe('first\nsecond\n')
    expect(job.settled).toBe(true)
    expect(job.tail().stdout).toBe('first\nsecond\n')
  })

  it('reports a non-zero exit as failed data, not as a transport error', async () => {
    const p = port([{ stderr: 'boom\n', errNext: 5, state: 'failed', exitCode: 2 }])
    const job = new RemoteShellJob(p, { jobId: 'job-2' })
    const result = await job.done
    expect(result.exitCode).toBe(2)
    expect(result.stderr).toBe('boom\n')
  })

  it('kill asks the worker and settles as killed', async () => {
    const p = port([{}, { state: 'killed', exitCode: -1 }])
    const job = new RemoteShellJob(p, { jobId: 'job-3' })
    job.kill()
    const result = await job.done
    expect(p.killed()).toBe(true)
    expect(result.exitCode).toBeNull()
  })

  it('detach keeps the abort signal from killing a background task', async () => {
    const p = port([{}, { state: 'done', exitCode: 0 }])
    const controller = new AbortController()
    const job = new RemoteShellJob(p, { jobId: 'job-4' }, { signal: controller.signal })
    job.detach()
    controller.abort()
    const result = await job.done
    expect(p.killed()).toBe(false)
    expect(result.exitCode).toBe(0)
  })
})
