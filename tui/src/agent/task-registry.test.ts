import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { spawnShellJob } from './run-shell.js'
import { TaskRegistry } from './task-registry.js'

const posix = it.runIf(process.platform !== 'win32')

async function until(cond: () => Promise<boolean> | boolean, ms = 8_000): Promise<void> {
  const started = Date.now()
  while (!(await cond())) {
    if (Date.now() - started > ms) throw new Error('condition not reached in time')
    await new Promise((r) => setTimeout(r, 20))
  }
}

async function makeDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'waw-tasks-'))
}

function registry(dir: string, extra: Partial<ConstructorParameters<typeof TaskRegistry>[0]> = {}) {
  const wakes: { text: string; sessionId: string }[] = []
  const reg = new TaskRegistry({ dir, wakeGraceMs: 20, ...extra })
  reg.setHooks({
    wake: (text, opts) => {
      wakes.push({ text, sessionId: opts.sessionId })
      return { ok: true }
    },
  })
  return { reg, wakes }
}

describe('TaskRegistry', () => {
  posix(
    'settles a detached job and wakes the session once',
    async () => {
      const dir = await makeDir()
      const { reg, wakes } = registry(dir)
      const command = 'printf hello; exit 3'
      const job = spawnShellJob({ command, onDeadline: 'none' })
      const task = await reg.adopt({ job, command, cwd: dir, sessionId: 's1' })

      await until(() => reg.get(task.id)?.status === 'failed')
      await until(() => wakes.length === 1)

      const first = wakes[0]!
      expect(first.sessionId).toBe('s1')
      expect(first.text).toContain('【后台任务失败】')
      expect(first.text).toContain(task.id)
      expect(reg.get(task.id)?.exitCode).toBe(3)
      expect(reg.get(task.id)?.wake).toBe('woken')
      // The log is on disk and readable after the process is gone.
      await until(async () => (await reg.output(task.id))?.stdout.includes('hello') === true)
      expect(await readFile(join(dir, `${task.id}.out`), 'utf8')).toContain('hello')
    },
    20_000,
  )

  posix(
    'a killed task never wakes the conversation',
    async () => {
      const dir = await makeDir()
      const { reg, wakes } = registry(dir)
      const command = 'sleep 30'
      const job = spawnShellJob({ command, onDeadline: 'none' })
      const task = await reg.adopt({ job, command, cwd: dir, sessionId: 's1' })

      expect(reg.kill(task.id).ok).toBe(true)
      await until(() => reg.get(task.id)?.status === 'killed')
      await new Promise((r) => setTimeout(r, 120))

      expect(wakes).toHaveLength(0)
      expect(reg.get(task.id)?.wake).toBe('none')
    },
    20_000,
  )

  posix(
    'a result read before the wake fires does not wake',
    async () => {
      const dir = await makeDir()
      const { reg, wakes } = registry(dir, { wakeGraceMs: 200 })
      const command = 'echo quick'
      const job = spawnShellJob({ command, onDeadline: 'none' })
      const task = await reg.adopt({ job, command, cwd: dir, sessionId: 's1' })

      await until(() => reg.get(task.id)?.status === 'done')
      reg.markDelivered(task.id)
      await new Promise((r) => setTimeout(r, 320))

      expect(wakes).toHaveLength(0)
      expect(reg.get(task.id)?.wake).toBe('skipped')
      expect(reg.get(task.id)?.delivered).toBe(true)
    },
    20_000,
  )

  posix(
    'tasks settling together produce one wake',
    async () => {
      const dir = await makeDir()
      const { reg, wakes } = registry(dir, { wakeGraceMs: 150 })
      const jobs = await Promise.all(
        ['a', 'b'].map(async (name) => {
          const command = `printf ${name}`
          const job = spawnShellJob({ command, onDeadline: 'none' })
          return reg.adopt({ job, command, cwd: dir, sessionId: 's1' })
        }),
      )

      await until(() => jobs.every((t) => reg.get(t.id)?.status === 'done'))
      await until(() => wakes.length === 1)
      await new Promise((r) => setTimeout(r, 200))

      expect(wakes).toHaveLength(1)
      const batch = wakes[0]!
      expect(batch.text).toContain('2 个后台任务已结束')
      for (const task of jobs) expect(batch.text).toContain(task.id)
    },
    20_000,
  )

  posix(
    'a task past the hard ceiling is killed',
    async () => {
      const dir = await makeDir()
      const { reg } = registry(dir, { maxRuntimeMs: 120 })
      const command = 'sleep 30'
      const job = spawnShellJob({ command, onDeadline: 'none' })
      const task = await reg.adopt({ job, command, cwd: dir, sessionId: 's1' })

      await until(() => reg.get(task.id)?.status === 'killed')
      expect(reg.get(task.id)?.error).toContain('max runtime')
    },
    20_000,
  )

  posix(
    'dispose kills live jobs and records them as killed',
    async () => {
      const dir = await makeDir()
      const { reg } = registry(dir)
      const command = 'sleep 30'
      const job = spawnShellJob({ command, onDeadline: 'none' })
      const task = await reg.adopt({ job, command, cwd: dir, sessionId: 's1' })

      reg.dispose()
      await until(() => job.settled)
      const onDisk = JSON.parse(await readFile(join(dir, `${task.id}.json`), 'utf8')) as {
        status: string
        error: string
      }
      expect(onDisk.status).toBe('killed')
      expect(onDisk.error).toBe('host shutdown')
    },
    20_000,
  )

  posix(
    'output keeps the log within its cap',
    async () => {
      const dir = await makeDir()
      const { reg } = registry(dir, { logCapBytes: 10 })
      const command = 'printf 123456789012345'
      const job = spawnShellJob({ command, onDeadline: 'none' })
      const task = await reg.adopt({ job, command, cwd: dir, sessionId: 's1' })

      await until(() => reg.get(task.id)?.status === 'done')
      const out = await reg.output(task.id)
      expect(out?.stdout.startsWith('1234567890')).toBe(true)
      expect(reg.get(task.id)?.logTruncated).toBe(true)
    },
    20_000,
  )

  it('marks the previous run`s running tasks as lost', async () => {
    const dir = await makeDir()
    await writeFile(
      join(dir, 'task-lostone.json'),
      JSON.stringify({
        id: 'task-lostone',
        kind: 'shell',
        command: 'sleep 999',
        cwd: dir,
        status: 'running',
        startedAt: new Date().toISOString(),
        exitCode: null,
        timedOut: false,
        notify: true,
        wake: 'none',
        delivered: false,
        bytesOut: 0,
        bytesErr: 0,
        logTruncated: false,
      }),
    )
    const { reg } = registry(dir)
    await reg.ready()

    const task = reg.get('task-lostone')
    expect(task?.status).toBe('lost')
    expect(task?.wake).toBe('none')
    expect(task?.error).toContain('host restarted')
  })

  posix('keeps workflow-owned tasks out of the conversation, wake list and strip', async () => {
    const dir = await makeDir()
    const { reg, wakes } = registry(dir)
    const command = 'printf internal'
    const job = spawnShellJob({ command, onDeadline: 'none' })
    const origin = {
      kind: 'workflow' as const,
      runId: 'run-42',
      role: 'dag-unit' as const,
      unitId: 'c1',
      nodeId: '5',
    }
    const task = await reg.adopt({ job, command, cwd: dir, sessionId: 's1', origin })

    await until(() => reg.get(task.id)?.status === 'done')
    await new Promise((r) => setTimeout(r, 80))

    expect(wakes).toHaveLength(0)
    expect(reg.get(task.id)?.origin).toMatchObject({ runId: 'run-42', unitId: 'c1' })
    expect(reg.list('s1').map((row) => row.id)).not.toContain(task.id)
    expect(reg.list('s1', { includeWorkflow: true }).map((row) => row.id)).toContain(task.id)
    expect(reg.list('s1', { origin }).map((row) => row.id)).toEqual([task.id])
    expect(reg.list('s1')).toEqual([])
  })
})
