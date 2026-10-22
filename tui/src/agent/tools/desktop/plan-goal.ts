import { mkdir, readFile, writeFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { ToolRegistry } from '../../tool-registry.js'
import type { DesktopToolPorts } from '../../desktop-ports/types.js'
import { jsonResult, textResult } from '../_result.js'

type Todo = { id: string; text: string; status: string }
type Plan = { id: string; title: string; todos: Todo[]; updatedAt: number }
type Goal = {
  objective: string
  status: string
  clarifiedObjective?: string
  updatedAt: number
}

async function planPath(root: string) {
  const dir = join(root, '.waw', 'plans')
  await mkdir(dir, { recursive: true })
  return join(dir, 'current.json')
}

async function goalPath(root: string) {
  const dir = join(root, '.waw', 'goals')
  await mkdir(dir, { recursive: true })
  return join(dir, 'current.json')
}

async function readJson<T>(path: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T
  } catch {
    return fallback
  }
}

export function registerDesktopPlanGoalTools(
  registry: ToolRegistry,
  ports: DesktopToolPorts,
): void {
  const root = () => ports.workspaceRoot

  registry.upsert(
    {
      name: 'cmd::plan::create',
      description: '创建/覆盖当前计划（落盘 .waw/plans/current.json）。',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          todos: { type: 'array' },
        },
        required: ['title'],
      },
      source: 'builtin',
      category: 'cmd',
    },
    async (args) => {
      const plan: Plan = {
        id: crypto.randomUUID(),
        title: String(args.title ?? 'plan'),
        todos: Array.isArray(args.todos)
          ? (args.todos as Todo[]).map((t, i) => ({
              id: t.id || String(i + 1),
              text: String(t.text ?? ''),
              status: t.status || 'pending',
            }))
          : [],
        updatedAt: Date.now(),
      }
      await writeFile(await planPath(root()), JSON.stringify(plan, null, 2), 'utf8')
      return jsonResult(plan)
    },
  )

  registry.upsert(
    {
      name: 'cmd::plan::get',
      description: '读取当前计划。',
      inputSchema: { type: 'object', properties: {} },
      source: 'builtin',
      category: 'cmd',
    },
    async () => jsonResult(await readJson(await planPath(root()), null)),
  )

  registry.upsert(
    {
      name: 'cmd::plan::update_todo',
      description: '更新计划中某条 todo。',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          text: { type: 'string' },
          status: { type: 'string' },
        },
        required: ['id'],
      },
      source: 'builtin',
      category: 'cmd',
    },
    async (args) => {
      const path = await planPath(root())
      const plan = await readJson<Plan | null>(path, null)
      if (!plan) return textResult('no plan', true)
      const todo = plan.todos.find((t) => t.id === String(args.id))
      if (!todo) return textResult('todo not found', true)
      if (typeof args.text === 'string') todo.text = args.text
      if (typeof args.status === 'string') todo.status = args.status
      plan.updatedAt = Date.now()
      await writeFile(path, JSON.stringify(plan, null, 2), 'utf8')
      return jsonResult(plan)
    },
  )

  registry.upsert(
    {
      name: 'cmd::plan::delete_todo',
      description: '删除计划 todo。',
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
      },
      source: 'builtin',
      category: 'cmd',
    },
    async (args) => {
      const path = await planPath(root())
      const plan = await readJson<Plan | null>(path, null)
      if (!plan) return textResult('no plan', true)
      plan.todos = plan.todos.filter((t) => t.id !== String(args.id))
      plan.updatedAt = Date.now()
      await writeFile(path, JSON.stringify(plan, null, 2), 'utf8')
      return jsonResult(plan)
    },
  )

  registry.upsert(
    {
      name: 'cmd::plan::clear',
      description: '清除当前计划。',
      inputSchema: { type: 'object', properties: {} },
      source: 'builtin',
      category: 'cmd',
    },
    async () => {
      try {
        await unlink(await planPath(root()))
      } catch {
        /* ok */
      }
      return jsonResult({ ok: true })
    },
  )

  registry.upsert(
    {
      name: 'cmd::goal::get',
      description: '读取当前目标。',
      inputSchema: { type: 'object', properties: {} },
      source: 'builtin',
      category: 'cmd',
    },
    async () => jsonResult(await readJson(await goalPath(root()), null)),
  )

  registry.upsert(
    {
      name: 'cmd::goal::update',
      description: '更新当前目标（落盘 .waw/goals/current.json）。',
      inputSchema: {
        type: 'object',
        properties: {
          objective: { type: 'string' },
          status: { type: 'string' },
          clarifiedObjective: { type: 'string' },
        },
      },
      source: 'builtin',
      category: 'cmd',
    },
    async (args) => {
      const path = await goalPath(root())
      const prev = await readJson<Goal | null>(path, null)
      const next: Goal = {
        objective: String(args.objective ?? prev?.objective ?? ''),
        status: String(args.status ?? prev?.status ?? 'active'),
        clarifiedObjective:
          typeof args.clarifiedObjective === 'string'
            ? args.clarifiedObjective
            : prev?.clarifiedObjective,
        updatedAt: Date.now(),
      }
      await writeFile(path, JSON.stringify(next, null, 2), 'utf8')
      return jsonResult(next)
    },
  )
}
