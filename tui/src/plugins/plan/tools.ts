/**
 * Plan mode: the ordered must-complete TODO list the model works through.
 *
 * Moved out of the desktop tool surface unchanged — this is a MECHANISM, not a
 * desktop-only tool: the web runtime has the same plan service, and the CLI
 * needs it for `/plan`. What it writes is still the product's own layout
 * (`<workspace>/.waw/plans/`), so the Plan UI reads the same files.
 */
import { join } from 'node:path'
import { jsonResult } from '../../agent/tools/_result.js'
import type { ToolDefinition, ToolHandler } from '../../agent/types.js'
import {
  PLAN_OBJECTIVE_MAX,
  readPlan,
  sessionKey,
  writePlan,
  type Plan,
  type PlanKind,
  type PlanStage,
  type PlanTodo,
  type PlanTodoStatus,
} from '../plan-goal/store.js'
import { stageOfTodo, stageSkillId } from './stages.js'

/**
 * The starting plan for each kind, ordered locate → implement → verify.
 *
 * The stage is carried on the row, not inferred at read time, because a row's
 * title may be rewritten by the model (`update_todo` takes a title) while the
 * step it stands for stays the same. `STAGE_BY_SCAFFOLD` in `stages.ts` is the
 * fallback for todos that have no stage at all.
 */
const TEMPLATES: Record<
  PlanKind,
  Array<{ scaffoldStep: string; title: string; stage: PlanStage }>
> = {
  project: [
    { scaffoldStep: 'gather-requirements', title: '采集主题与必须询问项', stage: 'locate' },
    { scaffoldStep: 'freeze-decisions', title: '固化技术决策（门槛 Q71–Q74）', stage: 'locate' },
    {
      scaffoldStep: 'write-principles',
      title: '写 docs/project-principles.md',
      stage: 'implement',
    },
    { scaffoldStep: 'scaffold-dirs', title: '初始化目录与工程配置', stage: 'implement' },
    { scaffoldStep: 'logging-baseline', title: '日志 / request id 骨架就位', stage: 'implement' },
    { scaffoldStep: 'verify', title: '跑通最小闭环并记录验证', stage: 'verify' },
  ],
  feature: [
    { scaffoldStep: 'clarify-scope', title: '明确目标、非目标、验收标准', stage: 'locate' },
    { scaffoldStep: 'blast-radius', title: '影响面（谁依赖、改哪些层）', stage: 'locate' },
    { scaffoldStep: 'write-plan', title: '分步实现计划（每步可验证）', stage: 'locate' },
    { scaffoldStep: 'implement', title: '按计划实现', stage: 'implement' },
    { scaffoldStep: 'test-verify', title: '测试与手动验收', stage: 'verify' },
    { scaffoldStep: 'docs-sync', title: '同步规范/README（若决策变更）', stage: 'verify' },
  ],
  problem: [
    { scaffoldStep: 'reproduce', title: '稳定复现与现象记录', stage: 'locate' },
    { scaffoldStep: 'hypothesize', title: '假设与排除顺序', stage: 'locate' },
    { scaffoldStep: 'evidence', title: '收集证据（日志/代码路径）', stage: 'locate' },
    { scaffoldStep: 'fix', title: '最小修复', stage: 'implement' },
    { scaffoldStep: 'regression', title: '回归验证', stage: 'verify' },
    { scaffoldStep: 'postmortem', title: '简要复盘', stage: 'verify' },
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
            // The stage and the book to read for it: the summary is the one place
            // the model is guaranteed to look between turns, so the method rides
            // along with the work item instead of living only in the prompt.
            stage: stageOfTodo(current),
            skill: stageSkillId(current),
          }
        : null,
      planDir: plan.planDir,
      hint: 'Work only on currentTodo. Mark it completed via cmd::plan::update_todo, then the next item is assigned. Full TODO list is in the Plan UI — do not paste into chat.',
    },
  }
}

/** The plan changed on disk. The plugin turns this into `plan_updated`. */
export type PlanChange = (plan: Plan | null, sessionId?: string) => void

/** The tools `cmd::plan::*` — one module owns all of them. */
export function planTools(
  workspaceRoot: string,
  onChange?: PlanChange,
): Array<[ToolDefinition, ToolHandler]> {
  const read = (id?: string) => readPlan(workspaceRoot, id)
  const write = (plan: Plan) => writePlan(workspaceRoot, plan)
  const changed = (plan: Plan | null, ctx: { sessionId?: string }): void =>
    onChange?.(plan, ctx.sessionId)

  return [
    [
      {
        name: 'cmd::plan::create',
        description:
          'Enter plan mode: create an ordered must-complete TODO plan (project|feature|problem) with locate → implement → verify stages. Do this before any change. Only currentTodo advances one-at-a-time; read the stage book named in its `skill` field. TODOs live on disk/UI — not in model context.',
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
          '进入 plan 模式：创建有序必须完成 TODO 计划（project|feature|problem），含 locate → implement → verify 三阶段。动手前先调用。一次只推进 currentTodo，阶段书见其 skill 字段。',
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
            stage: row.stage,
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
        await write(plan)
        changed(plan, ctx)
        return jsonResult({ ok: true, ...summaryForModel(plan), created: true })
      },
    ],
    [
      {
        name: 'cmd::plan::update_todo',
        description:
          'Patch a plan TODO: title and/or status. Completing current auto-assigns next.',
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
        const plan = await read(ctx.sessionId)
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
        await write(plan)
        changed(plan, ctx)
        return jsonResult({ ok: true, ...summaryForModel(plan) })
      },
    ],
    [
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
        const plan = await read(ctx.sessionId)
        if (!plan || plan.status === 'cleared' || !plan.todos.some((t) => t.id === todoId)) {
          return jsonResult({ error: 'no active plan or todo' }, true)
        }
        let todos = renumberTodos(plan.todos.filter((t) => t.id !== todoId))
        todos = ensureCurrentInProgress(todos)
        plan.todos = todos
        if (mustCompleteAllDone(todos) && plan.status === 'active') plan.status = 'done'
        await write(plan)
        changed(plan, ctx)
        return jsonResult({ ok: true, ...summaryForModel(plan) })
      },
    ],
    [
      {
        name: 'cmd::plan::clear',
        description: 'Clear the active plan and exit plan mode.',
        inputSchema: { type: 'object', properties: {} },
        usage: '清空活跃计划并退出 plan 模式。',
        source: 'builtin',
        category: 'cmd',
      },
      async (_args, ctx) => {
        const plan = await read(ctx.sessionId)
        if (plan) {
          plan.status = 'cleared'
          await write(plan)
          changed(null, ctx)
        }
        return jsonResult({ ok: true, plan: null, cleared: true })
      },
    ],
    [
      {
        name: 'cmd::plan::get',
        description: 'Short summary: progress + currentTodo only.',
        inputSchema: { type: 'object', properties: {} },
        usage: '返回计划简要：进度 + currentTodo。',
        source: 'builtin',
        category: 'cmd',
      },
      async (_args, ctx) => {
        const plan = await read(ctx.sessionId)
        return jsonResult(summaryForModel(plan && plan.status !== 'cleared' ? plan : null))
      },
    ],
  ]
}

export const PLAN_TOOL_NAMES: readonly string[] = [
  'cmd::plan::create',
  'cmd::plan::update_todo',
  'cmd::plan::delete_todo',
  'cmd::plan::clear',
  'cmd::plan::get',
]
