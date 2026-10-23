import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ToolRegistry } from '../../tool-registry.js'
import type { DesktopToolPorts } from '../../desktop-ports/types.js'
import { jsonResult, textResult } from '../_result.js'

type PlanTodoStatus = 'pending' | 'in_progress' | 'completed' | 'skipped'
type PlanKind = 'project' | 'feature' | 'problem'
type PlanStatus = 'active' | 'done' | 'cleared'

type PlanTodo = {
  id: string
  order: number
  title: string
  mustComplete: boolean
  status: PlanTodoStatus
  scaffoldStep: string
  detailAnchor: string
}

type Plan = {
  id: string
  sessionId: string
  kind: PlanKind
  title: string
  objective: string
  status: PlanStatus
  todos: PlanTodo[]
  planDir: string
  createdAt: string
  updatedAt: string
}

type GoalStatus =
  'clarifying' | 'awaiting_confirm' | 'active' | 'paused' | 'interrupted' | 'complete' | 'cleared'

/** Mirrors shared-types SessionGoal (web returns this object verbatim). */
type Goal = {
  objective: string
  status: GoalStatus
  startedAt: string
  updatedAt: string
  tokensUsed: number
  timeUsedSeconds: number
  tokenBudget?: number
  iterationCount: number
  clarifiedObjective?: string
}

const PLAN_OBJECTIVE_MAX = 4000

const TEMPLATES: Record<PlanKind, Array<{ scaffoldStep: string; title: string }>> = {
  project: [
    { scaffoldStep: 'gather-requirements', title: '采集主题与必须询问项' },
    { scaffoldStep: 'freeze-decisions', title: '固化技术决策（门槛 Q71–Q74）' },
    { scaffoldStep: 'write-principles', title: '写 docs/project-principles.md' },
    { scaffoldStep: 'scaffold-dirs', title: '初始化目录与工程配置' },
    { scaffoldStep: 'logging-baseline', title: '日志 / request id 骨架就位' },
    { scaffoldStep: 'verify', title: '跑通最小闭环并记录验证' },
  ],
  feature: [
    { scaffoldStep: 'clarify-scope', title: '明确目标、非目标、验收标准' },
    { scaffoldStep: 'blast-radius', title: '影响面（谁依赖、改哪些层）' },
    { scaffoldStep: 'write-plan', title: '分步实现计划（每步可验证）' },
    { scaffoldStep: 'implement', title: '按计划实现' },
    { scaffoldStep: 'test-verify', title: '测试与手动验收' },
    { scaffoldStep: 'docs-sync', title: '同步规范/README（若决策变更）' },
  ],
  problem: [
    { scaffoldStep: 'reproduce', title: '稳定复现与现象记录' },
    { scaffoldStep: 'hypothesize', title: '假设与排除顺序' },
    { scaffoldStep: 'evidence', title: '收集证据（日志/代码路径）' },
    { scaffoldStep: 'fix', title: '最小修复' },
    { scaffoldStep: 'regression', title: '回归验证' },
    { scaffoldStep: 'postmortem', title: '简要复盘' },
  ],
}

function inferKind(objective: string): PlanKind {
  const o = objective.toLowerCase()
  if (/bug|fix|报错|故障|排障|reproduce|error/.test(o)) return 'problem'
  if (/新项目|从零|scaffold|初始化项目|create project|新建/.test(o)) return 'project'
  return 'feature'
}

function slugify(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80)
}

function currentMustTodo(plan: Plan): PlanTodo | null {
  const must = [...plan.todos].filter((t) => t.mustComplete).sort((a, b) => a.order - b.order)
  return (
    must.find((t) => t.status === 'in_progress') ?? must.find((t) => t.status === 'pending') ?? null
  )
}

function mustCompleteAllDone(todos: PlanTodo[]): boolean {
  const must = todos.filter((t) => t.mustComplete)
  if (must.length === 0) return true
  return must.every((t) => t.status === 'completed' || t.status === 'skipped')
}

function renumberTodos(todos: PlanTodo[]): PlanTodo[] {
  return [...todos]
    .sort((a, b) => a.order - b.order)
    .map((t, i) => ({ ...t, order: i + 1, detailAnchor: slugify(`${i + 1}-${t.title}`) }))
}

function advanceAfterClosing(todos: PlanTodo[], closedId: string): PlanTodo[] {
  const nextPending = [...todos]
    .sort((a, b) => a.order - b.order)
    .find((t) => t.mustComplete && t.id !== closedId && t.status === 'pending')
  if (!nextPending) return todos
  return todos.map((t) =>
    t.id === nextPending.id ? { ...t, status: 'in_progress' as PlanTodoStatus } : t,
  )
}

function ensureCurrentInProgress(todos: PlanTodo[]): PlanTodo[] {
  const must = [...todos].filter((t) => t.mustComplete).sort((a, b) => a.order - b.order)
  if (must.some((t) => t.status === 'in_progress')) return todos
  const next = must.find((t) => t.status === 'pending')
  if (!next) return todos
  return todos.map((t) =>
    t.id === next.id ? { ...t, status: 'in_progress' as PlanTodoStatus } : t,
  )
}

/** Output aligned with web SessionPlanService.summaryForModel. */
function summaryForModel(plan: Plan | null): Record<string, unknown> {
  if (!plan) return { plan: null }
  const must = plan.todos.filter((t) => t.mustComplete)
  const done = must.filter((t) => t.status === 'completed' || t.status === 'skipped').length
  const current = currentMustTodo(plan)
  return {
    plan: {
      id: plan.id,
      kind: plan.kind,
      title: plan.title,
      status: plan.status,
      mustCompleteProgress: `${done}/${must.length}`,
      currentTodo: current
        ? {
            id: current.id,
            order: current.order,
            title: current.title,
            status: current.status,
            scaffoldStep: current.scaffoldStep,
            detailAnchor: current.detailAnchor,
          }
        : null,
      planDir: plan.planDir,
      hint: 'Work only on currentTodo. Mark it completed via plan_update_todo, then the next item is assigned. Full TODO list is in the Plan UI — do not paste into chat.',
    },
  }
}

export function registerDesktopPlanGoalTools(
  registry: ToolRegistry,
  ports: DesktopToolPorts,
): void {
  // Session ids are UUIDs; fall back to 'current' when a handler is invoked
  // outside a run (tests) or the id is not path-safe.
  const sessionKey = (id?: string) =>
    id && /^[a-zA-Z0-9_-]{1,64}$/.test(id) ? id : (ports.session.getId() ?? 'current')
  const planFile = (id?: string) =>
    join(ports.workspaceRoot, '.waw', 'plans', `${sessionKey(id)}.json`)
  const goalFile = (id?: string) =>
    join(ports.workspaceRoot, '.waw', 'goals', `${sessionKey(id)}.json`)

  const readPlan = async (id?: string): Promise<Plan | null> => {
    try {
      const plan = JSON.parse(await readFile(planFile(id), 'utf8')) as Plan
      return plan
    } catch {
      return null
    }
  }
  const writePlan = async (plan: Plan): Promise<void> => {
    const file = planFile(plan.sessionId)
    await mkdir(join(file, '..'), { recursive: true })
    plan.updatedAt = new Date().toISOString()
    await writeFile(file, JSON.stringify(plan, null, 2), 'utf8')
    // Web keeps the authoritative copy in .waw/plans/<id>/; mirror the layout so
    // planDir points at a directory that actually exists.
    const dir = join(ports.workspaceRoot, plan.planDir)
    await mkdir(dir, { recursive: true })
    await writeFile(
      join(dir, 'meta.json'),
      JSON.stringify(
        {
          id: plan.id,
          sessionId: plan.sessionId,
          kind: plan.kind,
          title: plan.title,
          objective: plan.objective,
          status: plan.status,
          createdAt: plan.createdAt,
          updatedAt: plan.updatedAt,
        },
        null,
        2,
      ),
      'utf8',
    )
    await writeFile(join(dir, 'todos.json'), JSON.stringify(plan.todos, null, 2), 'utf8')
  }
  const readGoal = async (id?: string): Promise<Goal | null> => {
    try {
      return JSON.parse(await readFile(goalFile(id), 'utf8')) as Goal
    } catch {
      return null
    }
  }
  const writeGoal = async (goal: Goal, id?: string): Promise<void> => {
    const file = goalFile(id)
    goal.updatedAt = new Date().toISOString()
    await mkdir(join(file, '..'), { recursive: true })
    await writeFile(file, JSON.stringify(goal, null, 2), 'utf8')
  }

  registry.upsert(
    {
      name: 'cmd::plan::create',
      description:
        'Enter plan mode: create an ordered must-complete TODO plan (project|feature|problem). Requires HITL (30s auto-approve). Only currentTodo advances one-at-a-time. TODOs live on disk/UI — not in model context.',
      inputSchema: {
        type: 'object',
        properties: {
          objective: { type: 'string', description: 'What to plan for' },
          kind: { type: 'string', enum: ['project', 'feature', 'problem'] },
          title: { type: 'string' },
        },
        required: ['objective'],
      },
      usage:
        '进入 plan 模式：创建有序必须完成 TODO 计划（project|feature|problem）。需 HITL（30s 自动同意）。一次只推进 currentTodo。',
      source: 'builtin',
      category: 'cmd',
    },
    async (args, ctx) => {
      const objective = String(args.objective ?? '').trim()
      if (!objective) return jsonResult({ error: 'plan objective must not be empty' }, true)
      if (objective.length > PLAN_OBJECTIVE_MAX) {
        return jsonResult(
          { error: `plan objective must be at most ${PLAN_OBJECTIVE_MAX} characters` },
          true,
        )
      }
      const kindRaw = String(args.kind ?? '')
      const kind: PlanKind =
        kindRaw === 'project' || kindRaw === 'feature' || kindRaw === 'problem'
          ? kindRaw
          : inferKind(objective)
      const title = String(args.title ?? '').trim() || objective.slice(0, 80)
      const id = crypto.randomUUID().replace(/-/g, '').slice(0, 16)
      const todos: PlanTodo[] = TEMPLATES[kind].map((row, i) => {
        const order = i + 1
        return {
          id: `t${order}`,
          order,
          title: row.title,
          mustComplete: true,
          status: i === 0 ? 'in_progress' : 'pending',
          scaffoldStep: row.scaffoldStep,
          detailAnchor: slugify(`${order}-${row.title}`),
        }
      })
      const now = new Date().toISOString()
      const plan: Plan = {
        id,
        sessionId: sessionKey(ctx.sessionId),
        kind,
        title,
        objective,
        status: 'active',
        todos,
        planDir: join('.waw', 'plans', id),
        createdAt: now,
        updatedAt: now,
      }
      await writePlan(plan)
      return jsonResult({ ok: true, ...summaryForModel(plan), created: true })
    },
  )

  registry.upsert(
    {
      name: 'cmd::plan::update_todo',
      description: 'Patch a plan TODO: title and/or status. Completing current auto-assigns next.',
      inputSchema: {
        type: 'object',
        properties: {
          todoId: { type: 'string' },
          title: { type: 'string', description: 'Optional new title' },
          status: { type: 'string', enum: ['pending', 'in_progress', 'completed', 'skipped'] },
        },
        required: ['todoId'],
      },
      usage: '更新计划 TODO：标题与/或状态。完成 current 会自动分配下一个。',
      source: 'builtin',
      category: 'cmd',
    },
    async (args, ctx) => {
      const todoId = String(args.todoId ?? '').trim()
      const title = typeof args.title === 'string' ? args.title.trim() : undefined
      const status = args.status as PlanTodoStatus | undefined
      if (!title && !status) return jsonResult({ error: 'provide title and/or status' }, true)
      const plan = await readPlan(ctx.sessionId)
      if (!plan || plan.status === 'cleared' || !plan.todos.some((t) => t.id === todoId)) {
        return jsonResult({ error: 'no active plan or todo' }, true)
      }
      let todos = plan.todos.map((t) => {
        if (t.id !== todoId) return t
        return {
          ...t,
          ...(title ? { title, detailAnchor: slugify(`${t.order}-${title}`) } : {}),
          ...(status ? { status } : {}),
        }
      })
      if (status === 'completed' || status === 'skipped') {
        todos = advanceAfterClosing(todos, todoId)
      } else if (status === 'in_progress') {
        todos = todos.map((t) =>
          t.id !== todoId && t.mustComplete && t.status === 'in_progress'
            ? { ...t, status: 'pending' as PlanTodoStatus }
            : t,
        )
      } else {
        todos = ensureCurrentInProgress(todos)
      }
      plan.todos = todos
      if (mustCompleteAllDone(todos) && plan.status === 'active') plan.status = 'done'
      await writePlan(plan)
      return jsonResult({ ok: true, ...summaryForModel(plan) })
    },
  )

  registry.upsert(
    {
      name: 'cmd::plan::delete_todo',
      description: 'Delete one plan TODO.',
      inputSchema: {
        type: 'object',
        properties: { todoId: { type: 'string' } },
        required: ['todoId'],
      },
      usage: '删除一个计划 TODO。',
      source: 'builtin',
      category: 'cmd',
    },
    async (args, ctx) => {
      const todoId = String(args.todoId ?? '').trim()
      const plan = await readPlan(ctx.sessionId)
      if (!plan || plan.status === 'cleared' || !plan.todos.some((t) => t.id === todoId)) {
        return jsonResult({ error: 'no active plan or todo' }, true)
      }
      let todos = renumberTodos(plan.todos.filter((t) => t.id !== todoId))
      todos = ensureCurrentInProgress(todos)
      plan.todos = todos
      if (mustCompleteAllDone(todos) && plan.status === 'active') plan.status = 'done'
      await writePlan(plan)
      return jsonResult({ ok: true, ...summaryForModel(plan) })
    },
  )

  registry.upsert(
    {
      name: 'cmd::plan::clear',
      description: 'Clear the active plan and exit plan mode.',
      inputSchema: { type: 'object', properties: {} },
      usage: '清空活跃计划并退出 plan 模式。',
      source: 'builtin',
      category: 'cmd',
    },
    async (_args, ctx) => {
      const plan = await readPlan(ctx.sessionId)
      if (plan) {
        plan.status = 'cleared'
        await writePlan(plan)
      }
      return jsonResult({ ok: true, plan: null, cleared: true })
    },
  )

  registry.upsert(
    {
      name: 'cmd::plan::get',
      description: 'Short summary: progress + currentTodo only.',
      inputSchema: { type: 'object', properties: {} },
      usage: '返回计划简要：进度 + currentTodo。',
      source: 'builtin',
      category: 'cmd',
    },
    async (_args, ctx) => {
      const plan = await readPlan(ctx.sessionId)
      return jsonResult(summaryForModel(plan && plan.status !== 'cleared' ? plan : null))
    },
  )

  registry.upsert(
    {
      name: 'cmd::goal::get',
      description: 'Return the active thread goal for this session, if any.',
      inputSchema: { type: 'object', properties: {} },
      usage: '返回当前会话活跃的 thread goal（若有）。',
      source: 'builtin',
      category: 'cmd',
    },
    async (_args, ctx) => {
      const stored = await readGoal(ctx.sessionId)
      const goal = stored && stored.status !== 'cleared' ? stored : null
      const remainingTokens =
        goal?.tokenBudget != null
          ? Math.max(0, goal.tokenBudget - (goal.tokensUsed ?? 0))
          : undefined
      return jsonResult({ goal, remainingTokens })
    },
  )

  registry.upsert(
    {
      name: 'cmd::goal::update',
      description:
        'Update the thread goal: awaiting_confirm with a clarified objective, or complete after an audit. Cannot pause or clear.',
      inputSchema: {
        type: 'object',
        properties: {
          status: {
            type: 'string',
            enum: ['awaiting_confirm', 'complete'],
            description: 'awaiting_confirm after clarify; complete after a real completion audit.',
          },
          clarifiedObjective: {
            type: 'string',
            description: 'Required when status is awaiting_confirm.',
          },
          // Desktop extension: desktop has no separate goal-creation path, so a
          // caller may seed the objective on first update. Web has no such field.
          objective: {
            type: 'string',
            description: 'desktop 扩展：首次创建 goal 时的目标描述',
          },
        },
        required: ['status'],
      },
      usage:
        '澄清后标 awaiting_confirm（含 clarifiedObjective）；审计通过后标 complete。不可 pause/clear。',
      source: 'builtin',
      category: 'cmd',
    },
    async (args, ctx) => {
      const status = String(args.status ?? '')
      const stored = await readGoal(ctx.sessionId)
      const current = stored && stored.status !== 'cleared' ? stored : null
      const now = new Date().toISOString()
      if (status === 'awaiting_confirm') {
        const clarified = String(args.clarifiedObjective ?? args.objective ?? '').trim()
        if (!clarified) return textResult('awaiting_confirm requires clarifiedObjective', true)
        if (clarified.length > PLAN_OBJECTIVE_MAX) {
          return textResult(
            `clarifiedObjective must be at most ${PLAN_OBJECTIVE_MAX} characters`,
            true,
          )
        }
        if (!current) {
          // Desktop extension: no service creates goals here, so allow the
          // first update to seed one when an objective was supplied.
          const seeded = String(args.objective ?? '').trim()
          if (!seeded) return textResult('no clarifying goal to confirm', true)
          const next: Goal = {
            objective: seeded,
            status: 'awaiting_confirm',
            startedAt: now,
            updatedAt: now,
            tokensUsed: 0,
            timeUsedSeconds: 0,
            iterationCount: 0,
            clarifiedObjective: clarified,
          }
          await writeGoal(next, ctx.sessionId)
          return jsonResult({ goal: next })
        }
        if (current.status !== 'clarifying' && current.status !== 'active') {
          return textResult('no clarifying goal to confirm', true)
        }
        const next: Goal = {
          ...current,
          status: 'awaiting_confirm',
          clarifiedObjective: clarified,
        }
        await writeGoal(next, ctx.sessionId)
        return jsonResult({ goal: next })
      }
      if (status !== 'complete') {
        return textResult(`invalid status: ${status} (use awaiting_confirm|complete)`, true)
      }
      if (!current || current.status !== 'active') {
        return textResult('no active goal to complete', true)
      }
      const next: Goal = { ...current, status: 'complete' }
      await writeGoal(next, ctx.sessionId)
      return jsonResult({ goal: next })
    },
  )
}
