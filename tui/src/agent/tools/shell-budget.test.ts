import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { TaskRegistry } from '../task-registry.js'
import { execShellWithBudget, type ShellTaskRuntime } from './shell-budget.js'

const posix = it.runIf(process.platform !== 'win32')
let registries: TaskRegistry[] = []

afterEach(() => {
  for (const reg of registries) reg.dispose()
  registries = []
})

async function runtime(foregroundMs: number): Promise<ShellTaskRuntime> {
  const dir = await mkdtemp(join(tmpdir(), 'waw-budget-'))
  const tasks = new TaskRegistry({ dir, wakeGraceMs: 20 })
  registries.push(tasks)
  return { tasks, foregroundMs }
}

async function until(cond: () => boolean, ms = 8_000): Promise<void> {
  const started = Date.now()
  while (!cond()) {
    if (Date.now() - started > ms) throw new Error('condition not reached in time')
    await new Promise((r) => setTimeout(r, 20))
  }
}

describe('execShellWithBudget', () => {
  it('runs a short command inline with no task', async () => {
    const rt = await runtime(5_000)
    const { execution, isError } = await execShellWithBudget(
      {
        command: process.platform === 'win32' ? 'Write-Output hi' : 'echo hi',
        cwd: process.cwd(),
        signal: new AbortController().signal,
        sessionId: 's1',
      },
      rt,
    )
    expect(isError).toBe(false)
    expect(execution.exitCode).toBe(0)
    expect(execution.stdout).toContain('hi')
    expect(execution.task).toBeUndefined()
    expect(rt.tasks.list('s1')).toHaveLength(0)
  }, 20_000)

  posix(
    'detaches when the budget expires instead of killing',
    async () => {
      const rt = await runtime(200)
      const started = Date.now()
      const { execution, isError } = await execShellWithBudget(
        { command: 'sleep 1; echo done', cwd: process.cwd(), signal: new AbortController().signal },
        rt,
      )
      // The call returns at the budget, not at the process's end.
      expect(Date.now() - started).toBeLessThan(900)
      expect(isError).toBe(false)
      expect(execution.timedOut).toBe(false)
      expect(execution.task?.status).toBe('running')
      expect(execution.hint).toContain('cmd::task')

      const id = execution.task!.id
      await until(() => rt.tasks.get(id)?.status === 'done')
      expect(rt.tasks.get(id)?.exitCode).toBe(0)
    },
    20_000,
  )

  posix(
    'background:true detaches at once',
    async () => {
      const rt = await runtime(60_000)
      const started = Date.now()
      const { execution } = await execShellWithBudget(
        {
          command: 'sleep 1',
          cwd: process.cwd(),
          signal: new AbortController().signal,
          background: true,
        },
        rt,
      )
      expect(Date.now() - started).toBeLessThan(1_000)
      expect(execution.task?.status).toBe('running')
      expect(execution.foregroundMs).toBe(0)
    },
    20_000,
  )

  posix(
    'the model`s timeoutMs is the budget, and 0 detaches immediately',
    async () => {
      const rt = await runtime(60_000)
      const { execution } = await execShellWithBudget(
        {
          command: 'sleep 1',
          cwd: process.cwd(),
          signal: new AbortController().signal,
          timeoutMs: 0,
        },
        rt,
      )
      expect(execution.task?.status).toBe('running')
      expect(execution.foregroundMs).toBe(0)
    },
    20_000,
  )

  posix(
    'a large timeoutMs cannot extend the budget',
    async () => {
      // Sessions passed five-to-thirty-minute timeouts to "give the build time",
      // which blocked the conversation for exactly that long. The budget is a
      // ceiling: the process still runs, it just detaches on schedule.
      const rt = await runtime(200)
      const started = Date.now()
      const { execution } = await execShellWithBudget(
        {
          command: 'sleep 1; echo done',
          cwd: process.cwd(),
          signal: new AbortController().signal,
          timeoutMs: 600_000,
        },
        rt,
      )
      expect(Date.now() - started).toBeLessThan(900)
      expect(execution.task?.status).toBe('running')
      expect(execution.foregroundMs).toBe(200)
    },
    20_000,
  )

  posix(
    'a shorter timeoutMs is honoured',
    async () => {
      const rt = await runtime(60_000)
      const started = Date.now()
      const { execution } = await execShellWithBudget(
        {
          command: 'sleep 1; echo done',
          cwd: process.cwd(),
          signal: new AbortController().signal,
          timeoutMs: 150,
        },
        rt,
      )
      expect(Date.now() - started).toBeLessThan(900)
      expect(execution.task?.status).toBe('running')
      expect(execution.foregroundMs).toBe(150)
    },
    20_000,
  )

  posix(
    'a background command on a remote host becomes a task, not a local process',
    async () => {
      // The user's long build lives on the remote machine; the task panel,
      // wake notice and cmd::task must treat it exactly like a local one.
      const rt = await runtime(60_000)
      let polls = 0
      const jobOpts: Array<{ cwd: string; shell?: string }> = []
      const remote = {
        startJob: async (_command: string, opts: { cwd: string; shell?: string }) => {
          jobOpts.push(opts)
          return { jobId: 'job-1', pid: 99 }
        },
        jobOutput: async () => {
          polls += 1
          return polls === 1
            ? {
                stdout: 'building\n',
                stderr: '',
                outNext: 9,
                errNext: 0,
                state: 'running' as const,
                exitCode: 0,
              }
            : {
                stdout: 'done\n',
                stderr: '',
                outNext: 14,
                errNext: 0,
                state: 'done' as const,
                exitCode: 0,
              }
        },
        jobKill: async () => {},
      }
      const { execution, isError } = await execShellWithBudget(
        {
          command: 'npm run build',
          cwd: '/data/ws',
          signal: new AbortController().signal,
          sessionId: 's1',
          background: true,
          remote,
          remoteShell: 'gitbash',
        },
        rt,
      )
      expect(jobOpts[0]?.shell).toBe('gitbash')
      expect(isError).toBe(false)
      expect(execution.task?.status).toBe('running')
      expect(execution.foregroundMs).toBe(0)
      const id = execution.task!.id
      expect(rt.tasks.get(id)?.command).toBe('npm run build')
      await until(() => rt.tasks.get(id)?.status === 'done')
      expect(rt.tasks.get(id)?.exitCode).toBe(0)
      const out = await rt.tasks.output(id)
      expect(out?.stdout).toContain('building')
      expect(out?.stdout).toContain('done')
    },
    20_000,
  )

  posix(
    'without a runtime the timeout still kills',
    async () => {
      const { execution, isError } = await execShellWithBudget({
        command: 'sleep 5',
        cwd: process.cwd(),
        signal: new AbortController().signal,
        timeoutMs: 150,
      })
      expect(execution.timedOut).toBe(true)
      expect(execution.task).toBeUndefined()
      expect(isError).toBe(true)
    },
    20_000,
  )
})
