import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { TaskRegistry } from '../../agent/task-registry.js'
import { spawnShellJob } from '../../agent/run-shell.js'
import type { CallToolResult, ToolContext } from '../../agent/types.js'
import { taskDefinition, taskHandler, type TaskToolOptions } from './tool.js'

const posix = it.runIf(process.platform !== 'win32')
let registries: TaskRegistry[] = []

afterEach(() => {
  for (const reg of registries) reg.dispose()
  registries = []
})

function read(result: CallToolResult): Record<string, unknown> {
  const first = result.content[0]
  if (!first || !('text' in first)) return {}
  try {
    return JSON.parse(first.text) as Record<string, unknown>
  } catch {
    return { text: first.text }
  }
}

async function setup(options: TaskToolOptions = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'waw-cmd-task-'))
  const tasks = new TaskRegistry({ dir, wakeGraceMs: 20 })
  registries.push(tasks)
  // Stand-in for shell::exec's detach path: a real process, adopted at once.
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  const handler = taskHandler(
    tasks,
    async (name, args) => {
      calls.push({ name, args })
      const command = String(args.command ?? '')
      const job = spawnShellJob({ command, onDeadline: 'none' })
      job.detach('background')
      const task = await tasks.adopt({ job, command, cwd: dir, sessionId: 's1' })
      return {
        content: [
          { type: 'text', text: JSON.stringify({ task: { id: task.id, status: 'running' } }) },
        ],
        task: { id: task.id, status: 'running' },
      }
    },
    options,
  )
  const ctx: ToolContext = {
    requestId: 'req-1',
    signal: new AbortController().signal,
    workspaceRoot: dir,
    sessionId: 's1',
  }
  return { tasks, handler, ctx, calls }
}

describe('cmd::task', () => {
  it('advertises the actions it implements', () => {
    const def = taskDefinition()
    const props = def.inputSchema.properties as Record<string, { enum?: string[] }>
    expect(props.action?.enum).toEqual(['start', 'list', 'status', 'output', 'wait', 'kill'])
  })

  posix(
    'start detaches and hands back the task id',
    async () => {
      const { handler, ctx, calls } = await setup()
      const r = read(await handler({ action: 'start', command: 'sleep 0.3; echo finished' }, ctx))
      expect(r.ok).toBe(true)
      expect(String(r.taskId)).toMatch(/^task-/)
      expect(String(r.hint)).toContain('cmd::task action=output')
      // The shell call is made with background:true — the model's "start" must not
      // wait for the budget.
      expect(calls[0]?.name).toBe('shell::exec')
      expect(calls[0]?.args.background).toBe(true)

      const list = read(await handler({ action: 'list' }, ctx))
      expect(list.count).toBe(1)
    },
    20_000,
  )

  posix(
    'wait returns the settled output and marks it read',
    async () => {
      const { handler, ctx, tasks } = await setup()
      const started = read(await handler({ action: 'start', command: 'sleep 0.2; echo done' }, ctx))
      const id = String(started.taskId)
      const waited = read(await handler({ action: 'wait', taskId: id, waitMs: 5_000 }, ctx))
      expect(waited.settled).toBe(true)
      expect(String(waited.stdout)).toContain('done')
      expect(tasks.get(id)?.delivered).toBe(true)
    },
    20_000,
  )

  posix(
    'wait gives up at its budget and says the task is still running',
    async () => {
      const { handler, ctx } = await setup()
      const started = read(await handler({ action: 'start', command: 'sleep 30' }, ctx))
      const waited = read(
        await handler({ action: 'wait', taskId: String(started.taskId), waitMs: 400 }, ctx),
      )
      expect(waited.settled).toBe(false)
      expect(waited.status).toBe('running')
    },
    20_000,
  )

  posix(
    'stops holding the turn once the run has spent its wait budget',
    async () => {
      // Four 50 s waits on one long task is what a recorded session did after the
      // task had already been detached: the conversation stayed busy for minutes
      // and the wake had nowhere to land. The second wait here must answer at
      // once, and a new run gets a fresh budget.
      const { handler, ctx } = await setup({ waitTotalMs: 250 })
      const started = read(await handler({ action: 'start', command: 'sleep 30' }, ctx))
      const id = String(started.taskId)

      const first = read(await handler({ action: 'wait', taskId: id, waitMs: 250 }, ctx))
      expect(first.settled).toBe(false)
      expect(first.waitMs).toBe(250)

      const before = Date.now()
      const second = read(await handler({ action: 'wait', taskId: id, waitMs: 5_000 }, ctx))
      expect(Date.now() - before).toBeLessThan(150)
      expect(second.settled).toBe(false)
      expect(second.waitMs).toBe(0)
      expect(String(second.hint)).toContain('不要继续轮询')

      const fresh = { ...ctx, requestId: 'req-2' }
      const third = read(await handler({ action: 'wait', taskId: id, waitMs: 100 }, fresh))
      expect(third.waitMs).toBe(100)
      expect(third.settled).toBe(false)
    },
    20_000,
  )

  posix(
    'kill stops the task',
    async () => {
      const { handler, ctx, tasks } = await setup()
      const started = read(await handler({ action: 'start', command: 'sleep 30' }, ctx))
      const id = String(started.taskId)
      const killed = read(await handler({ action: 'kill', taskId: id }, ctx))
      expect(killed.ok).toBe(true)
      for (let i = 0; i < 200 && tasks.get(id)?.status === 'running'; i++) {
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(tasks.get(id)?.status).toBe('killed')
    },
    20_000,
  )

  it('refuses an unknown task id with the ones it knows', async () => {
    const { handler, ctx } = await setup()
    const r = await handler({ action: 'status', taskId: 'task-nope' }, ctx)
    expect(r.isError).toBe(true)
    expect(read(r).text).toContain('unknown task')
  })

  it('rejects an unknown action instead of guessing', async () => {
    const { handler, ctx } = await setup()
    const r = await handler({ action: 'resume' }, ctx)
    expect(r.isError).toBe(true)
    expect(read(r).text).toContain('unknown action')
  })
})
