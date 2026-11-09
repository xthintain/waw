/**
 * Plan mode: the ordered must-complete TODO list the model works through.
 *
 * Moved out of the desktop tool surface unchanged — this is a MECHANISM, not a
 * desktop-only tool: the web runtime has the same plan service, and the CLI
 * needs it for `/plan`. What it writes is still the product's own layout
 * (`<workspace>/.waw/plans/`), so the Plan UI reads the same files.
 *
 * The rules live in `mutations.ts`, and the disk/emit half in `service.ts`:
 * the desktop's `/plan/todo` route applies the SAME rules, so a child task
 * created from the UI advances and completes exactly like one the model added.
 */
import { jsonResult } from '../../agent/tools/_result.js'
import type { ToolDefinition, ToolHandler } from '../../agent/types.js'
import {
  PLAN_WEIGHTS,
  type Plan,
  type PlanKind,
  type PlanStage,
  type PlanTodoStatus,
  type PlanWeight,
} from './store.js'
import { currentTodo, mustTodos } from './mutations.js'
import { playbookForPlan } from './playbooks.js'
import type { PlanService } from './service.js'
import { PLAN_CONSTRUCTION_SKILL_IDS, stageOfTodo, stageSkillId } from './stages.js'

/** Output aligned with web SessionPlanService.summaryForModel. */
export function summaryForModel(plan: Plan | null): Record<string, unknown> {
  if (!plan) return { plan: null }
  const must = mustTodos(plan.todos)
  const done = must.filter((t) => t.status === 'completed' || t.status === 'skipped').length
  const current = currentTodo(plan.todos)
  return {
    plan: {
      id: plan.id,
      kind: plan.kind,
      weight: plan.weight ?? 'standard',
      // The chain this plan follows, derived from kind + weight. It is the one
      // route marker the model sees on every plan tool result, so it does not
      // have to remember the router's table between turns.
      playbook: playbookForPlan(plan.kind, plan.weight ?? 'standard'),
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

/** The tools `cmd::plan::*` — one module owns all of them. */
export function planTools(service: PlanService): Array<[ToolDefinition, ToolHandler]> {
  const read = (sessionId?: string) => service.read(sessionId)

  return [
    [
      {
        name: 'cmd::plan::create',
        description:
          'Enter plan mode only when the work needs multi-step tracking (several dependent steps, progress/evidence to keep across turns, or a run that may be interrupted and resumed). For a question, a lookup, or a one-step change, do not create a plan. kind picks the template (project|feature|problem); weight picks its size — quick = 3 steps for one small reversible change, standard = the kind template, deep = standard + 影响面 / 观测 / 回滚 for protocol, data, release or irreversible work. If the size is not obvious, read waw-plan-frame first. After creating, read waw-plan-decompose and trim/rename/extend the template so every todo is independently verifiable. Only currentTodo advances; read the stage book named in its `skill` field. The plan summary `playbook` field names the task-chain book for this plan (read it once to fix the route, then follow the stage books). TODOs live on disk/UI — not in model context. The template’s rows are authoritative for which tools and books apply — a row that names a capability tool (for example a spec step) carries its own method, so follow the row instead of assuming a workflow.',
        inputSchema: {
          type: 'object',
          properties: {
            objective: { type: 'string', description: 'What to plan for' },
            kind: { type: 'string', enum: ['project', 'feature', 'problem'] },
            weight: {
              type: 'string',
              enum: ['quick', 'standard', 'deep'],
              description:
                'quick：一两处文件、可逆、一条命令可验收；standard：默认；deep：跨层/协议/数据/发布/不可逆',
            },
            title: { type: 'string' },
          },
          required: ['objective'],
        },
        usage:
          '进入 plan 模式：仅在任务需要多步追踪时创建有序必须完成 TODO 计划（project|feature|problem），含 locate → implement → verify 三阶段。问答、单次查询或一步改动不要建计划；规模不确定先读 waw-plan-frame，创建后按 waw-plan-decompose 裁剪模板。一次只推进 currentTodo，阶段书见其 skill 字段。',
        source: 'builtin',
        category: 'cmd',
      },
      async (args, ctx) => {
        const objective = String(args.objective ?? '').trim()
        const kindRaw = String(args.kind ?? '')
        const kind: PlanKind | undefined =
          kindRaw === 'project' || kindRaw === 'feature' || kindRaw === 'problem'
            ? kindRaw
            : undefined
        const weightRaw = String(args.weight ?? '')
        const weight: PlanWeight | undefined = (PLAN_WEIGHTS as readonly string[]).includes(
          weightRaw,
        )
          ? (weightRaw as PlanWeight)
          : undefined
        const title = String(args.title ?? '').trim() || undefined
        const result = await service.create(
          {
            objective,
            ...(kind ? { kind } : {}),
            ...(weight ? { weight } : {}),
            ...(title ? { title } : {}),
          },
          ctx.sessionId,
        )
        if (!result.ok) return jsonResult({ error: result.error }, true)
        return jsonResult({
          ok: true,
          ...summaryForModel(result.plan),
          created: true,
          // The two construction books are named here because the create result
          // is the one message a model always reads between "plan exists" and
          // "first todo starts"; there is no todo whose `skill` could carry them.
          construction: {
            books: [PLAN_CONSTRUCTION_SKILL_IDS.frame, PLAN_CONSTRUCTION_SKILL_IDS.decompose],
            note: '模板只是草稿：用 cmd::plan::delete_todo / update_todo / add_todo 裁成每条都可独立验收的 todo；方法见 waw-plan-decompose。',
          },
        })
      },
    ],
    [
      {
        name: 'cmd::plan::add_todo',
        description:
          'Add a TODO to the active plan, optionally nested under a parent (a sub-task or a group = sub-plan). Use kind=group for a heading whose children are the work; adding a child to a task turns it into a group. Nesting is limited to 3 levels. The new item joins the same plan file and UI.',
        inputSchema: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            parentId: { type: 'string', description: 'Optional parent todo id' },
            kind: {
              type: 'string',
              enum: ['task', 'group'],
              description: 'task (default) or group (sub-plan heading)',
            },
            stage: { type: 'string', enum: ['locate', 'implement', 'verify'] },
            mustComplete: { type: 'boolean' },
          },
          required: ['title'],
        },
        usage:
          '向当前计划追加 TODO；可用 parentId 挂到某个任务/子计划下（kind=group 表示子计划分组）。最多 3 层。',
        source: 'builtin',
        category: 'cmd',
      },
      async (args, ctx) => {
        const title = String(args.title ?? '').trim()
        const parentId = String(args.parentId ?? '').trim() || undefined
        const kind = args.kind === 'group' ? 'group' : args.kind === 'task' ? 'task' : undefined
        const stageRaw = String(args.stage ?? '')
        const stage: PlanStage | undefined =
          stageRaw === 'locate' || stageRaw === 'implement' || stageRaw === 'verify'
            ? stageRaw
            : undefined
        const mustComplete = typeof args.mustComplete === 'boolean' ? args.mustComplete : undefined
        const result = await service.addTodo(
          {
            title,
            ...(parentId ? { parentId } : {}),
            ...(kind ? { kind } : {}),
            ...(stage ? { stage } : {}),
            ...(mustComplete !== undefined ? { mustComplete } : {}),
          },
          ctx.sessionId,
        )
        if (!result.ok) return jsonResult({ error: result.error }, true)
        return jsonResult({ ok: true, ...summaryForModel(result.plan), added: true })
      },
    ],
    [
      {
        name: 'cmd::plan::update_todo',
        description:
          'Patch a plan TODO: title, status and/or stage. Completing current auto-assigns next. A group cannot be current; close its children instead.',
        inputSchema: {
          type: 'object',
          properties: {
            todoId: { type: 'string' },
            title: { type: 'string', description: 'Optional new title' },
            status: { type: 'string', enum: ['pending', 'in_progress', 'completed', 'skipped'] },
            stage: { type: 'string', enum: ['locate', 'implement', 'verify'] },
          },
          required: ['todoId'],
        },
        usage: '更新计划 TODO：标题、状态与/或阶段。完成 current 会自动分配下一个。',
        source: 'builtin',
        category: 'cmd',
      },
      async (args, ctx) => {
        const todoId = String(args.todoId ?? '').trim()
        if (!todoId) return jsonResult({ error: 'todoId required' }, true)
        const title = typeof args.title === 'string' ? args.title.trim() : undefined
        const status = args.status as PlanTodoStatus | undefined
        const stageRaw = String(args.stage ?? '')
        const stage: PlanStage | undefined =
          stageRaw === 'locate' || stageRaw === 'implement' || stageRaw === 'verify'
            ? stageRaw
            : undefined
        if (title === undefined && status === undefined && stage === undefined) {
          return jsonResult({ error: 'provide title, status and/or stage' }, true)
        }
        const result = await service.updateTodo(
          {
            todoId,
            ...(title ? { title } : {}),
            ...(status ? { status } : {}),
            ...(stage ? { stage } : {}),
          },
          ctx.sessionId,
        )
        if (!result.ok) return jsonResult({ error: result.error }, true)
        return jsonResult({ ok: true, ...summaryForModel(result.plan) })
      },
    ],
    [
      {
        name: 'cmd::plan::delete_todo',
        description: 'Delete one plan TODO; deleting a group removes its descendants too.',
        inputSchema: {
          type: 'object',
          properties: { todoId: { type: 'string' } },
          required: ['todoId'],
        },
        usage: '删除一个计划 TODO；删除分组会级联删除其子项。',
        source: 'builtin',
        category: 'cmd',
      },
      async (args, ctx) => {
        const todoId = String(args.todoId ?? '').trim()
        if (!todoId) return jsonResult({ error: 'todoId required' }, true)
        const result = await service.deleteTodo(todoId, ctx.sessionId)
        if (!result.ok) return jsonResult({ error: result.error }, true)
        return jsonResult({
          ok: true,
          ...summaryForModel(result.plan),
          ...(result.deleted !== undefined ? { deleted: result.deleted } : {}),
        })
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
        const result = await service.clear(ctx.sessionId)
        if (!result.ok) return jsonResult({ error: result.error }, true)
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
  'cmd::plan::add_todo',
  'cmd::plan::update_todo',
  'cmd::plan::delete_todo',
  'cmd::plan::clear',
  'cmd::plan::get',
]
