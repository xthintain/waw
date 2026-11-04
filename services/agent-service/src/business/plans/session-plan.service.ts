// 会话 Plan：权威落盘 .waw/plans/<id>/，memory 仅缓存索引供 WS/UI。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type {
  PlanStage,
  PlanTodoItem,
  PlanTodoStatus,
  SessionPlan,
  SessionPlanKind,
  SessionPlanStatus,
} from '@waw/shared-types'
import type { ConversationMemory } from '../conversation-memory'
import type { WorkspaceSettingsService } from '../settings/workspace-settings.service'
import { emitPlanUpdated } from '../plan-event-bus'
import { stageOfTodo, stageSkillId } from './plan-stages'
import { layerLogger } from '../../shared/logger'

const log = layerLogger('session-plan', 'run', 'basic')

const PLAN_OBJECTIVE_MAX = 4000

export function validatePlanObjective(objective: string): string {
  const t = objective.trim()
  if (!t) throw new Error('plan objective must not be empty')
  if (t.length > PLAN_OBJECTIVE_MAX) {
    throw new Error(`plan objective must be at most ${PLAN_OBJECTIVE_MAX} characters`)
  }
  return t
}

function slugify(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80)
}

type TemplateRow = { scaffoldStep: string; title: string; stage: PlanStage }

/**
 * 三类计划的起始 TODO，按 locate → implement → verify 排序。
 *
 * stage 落在行上而不是读取时推导：模型可以改标题（editTodo 接受 title），
 * 但这一行代表的步骤不变。没有 stage 的旧 todo 由 STAGE_BY_SCAFFOLD 回退。
 */
const TEMPLATES: Record<SessionPlanKind, TemplateRow[]> = {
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

function buildPlanMarkdown(opts: {
  kind: SessionPlanKind
  title: string
  objective: string
  todos: PlanTodoItem[]
}): string {
  const lines = [
    `# ${opts.title}`,
    '',
    `- kind: \`${opts.kind}\``,
    `- objective: ${opts.objective}`,
    '- skill: scaffold (builtin)',
    '',
    '## 总则',
    '',
    '遵循 **计划 → 确认 → 执行 → 验证**。下列为有序必须完成项；详情见各节。',
    '',
  ]
  for (const t of opts.todos) {
    lines.push(`## ${t.order}. ${t.title}`)
    lines.push('')
    lines.push(`- scaffoldStep: \`${t.scaffoldStep}\``)
    lines.push(`- stage: \`${stageOfTodo(t)}\`（技能书 \`${stageSkillId(t)}\`）`)
    lines.push(`- mustComplete: ${t.mustComplete}`)
    lines.push(`- detailAnchor: \`${t.detailAnchor}\``)
    lines.push('')
    lines.push('（在此节补充验收标准与具体步骤。）')
    lines.push('')
  }
  return lines.join('\n')
}

export class SessionPlanService {
  constructor(
    private readonly memory: ConversationMemory,
    private readonly workspace: WorkspaceSettingsService,
  ) {}

  get(sessionId: string, userId: string): SessionPlan | null {
    const cached = this.memory.getPlan(sessionId, userId)
    if (cached) {
      const refreshed = this.readPlanFromDisk(cached.id) ?? cached
      if (refreshed !== cached) this.memory.setPlan(sessionId, userId, refreshed)
      return refreshed
    }
    const plan = this.loadActiveFromSessionPointer(sessionId, userId)
    log.debug({ sessionId, userId, planId: plan?.id ?? null }, 'plan get')
    return plan
  }

  create(opts: {
    sessionId: string
    userId: string
    objective: string
    kind?: SessionPlanKind
    title?: string
    /** 用户 slash / 已批准：跳过「未审批」语义（工具层处理 HITL） */
  }): SessionPlan {
    log.info(
      { sessionId: opts.sessionId, userId: opts.userId, objLen: opts.objective?.length ?? 0 },
      'plan create start',
    )
    const objective = validatePlanObjective(opts.objective)
    const kind = opts.kind ?? inferKind(objective)
    const title = (opts.title?.trim() || objective.slice(0, 80)).trim()
    const id = randomUUID().replace(/-/g, '').slice(0, 16)
    const root = this.workspace.peekWorkspaceRoot()
    const planDirRel = join('.waw', 'plans', id)
    const planAbs = join(root, planDirRel)
    mkdirSync(planAbs, { recursive: true })

    const rows = TEMPLATES[kind]
    const todos: PlanTodoItem[] = rows.map((r, i) => {
      const order = i + 1
      const detailAnchor = slugify(`${order}-${r.title}`)
      return {
        id: `t${order}`,
        order,
        title: r.title,
        mustComplete: true,
        /** 串行：首项立即进入进行中，其余 pending */
        status: (i === 0 ? 'in_progress' : 'pending') as PlanTodoStatus,
        scaffoldStep: r.scaffoldStep,
        detailAnchor,
        stage: r.stage,
      }
    })

    const now = new Date().toISOString()
    const plan: SessionPlan = {
      id,
      sessionId: opts.sessionId,
      kind,
      title,
      objective,
      status: 'active',
      todos,
      planDir: planDirRel,
      createdAt: now,
      updatedAt: now,
    }

    writeFileSync(
      join(planAbs, 'plan.md'),
      buildPlanMarkdown({ kind, title, objective, todos }),
      'utf8',
    )
    writeFileSync(join(planAbs, 'todos.json'), `${JSON.stringify(todos, null, 2)}\n`, 'utf8')
    writeFileSync(
      join(planAbs, 'meta.json'),
      `${JSON.stringify(
        {
          id,
          sessionId: opts.sessionId,
          kind,
          title,
          objective,
          status: plan.status,
          createdAt: now,
          updatedAt: now,
        },
        null,
        2,
      )}\n`,
      'utf8',
    )
    this.writeSessionPointer(root, opts.sessionId, id)
    this.memory.setPlan(opts.sessionId, opts.userId, plan)
    emitPlanUpdated({ sessionId: opts.sessionId, userId: opts.userId })
    log.info({ sessionId: opts.sessionId, userId: opts.userId, planId: id, kind }, 'plan created')
    return plan
  }

  patchStatus(sessionId: string, userId: string, status: SessionPlanStatus): SessionPlan | null {
    const plan = this.get(sessionId, userId)
    if (!plan) return null
    const next: SessionPlan = {
      ...plan,
      status,
      updatedAt: new Date().toISOString(),
    }
    this.persistMeta(next)
    this.memory.setPlan(sessionId, userId, status === 'cleared' ? null : next)
    if (status === 'cleared') {
      this.writeSessionPointer(this.workspace.peekWorkspaceRoot(), sessionId, null)
    }
    emitPlanUpdated({ sessionId, userId })
    log.debug({ sessionId, userId, planId: plan.id, status }, 'plan status patched')
    return status === 'cleared' ? null : next
  }

  updateTodo(
    sessionId: string,
    userId: string,
    todoId: string,
    status: PlanTodoStatus,
  ): SessionPlan | null {
    return this.patchTodo(sessionId, userId, todoId, { status })
  }

  editTodo(
    sessionId: string,
    userId: string,
    todoId: string,
    patch: { title?: string; status?: PlanTodoStatus },
  ): SessionPlan | null {
    return this.patchTodo(sessionId, userId, todoId, patch)
  }

  deleteTodo(sessionId: string, userId: string, todoId: string): SessionPlan | null {
    const plan = this.get(sessionId, userId)
    if (!plan) return null
    if (!plan.todos.some((t) => t.id === todoId)) return null
    let todos = plan.todos.filter((t) => t.id !== todoId)
    todos = renumberTodos(todos)
    todos = ensureCurrentInProgress(todos)
    const next = this.finalizeTodos(sessionId, userId, plan, todos)
    if (mustCompleteAllDone(next.todos) && next.status === 'active') {
      return this.patchStatus(sessionId, userId, 'done') ?? next
    }
    log.debug({ sessionId, userId, planId: plan.id, todoId }, 'plan todo deleted')
    return next
  }

  clear(sessionId: string, userId: string): null {
    this.patchStatus(sessionId, userId, 'cleared')
    return null
  }

  private patchTodo(
    sessionId: string,
    userId: string,
    todoId: string,
    patch: { title?: string; status?: PlanTodoStatus },
  ): SessionPlan | null {
    const plan = this.get(sessionId, userId)
    if (!plan) return null
    if (!plan.todos.some((t) => t.id === todoId)) return null

    let todos = plan.todos.map((t) => {
      if (t.id !== todoId) return t
      const title = patch.title?.trim()
      return {
        ...t,
        ...(title ? { title, detailAnchor: slugify(`${t.order}-${title}`) } : {}),
        ...(patch.status ? { status: patch.status } : {}),
      }
    })

    if (patch.status === 'completed' || patch.status === 'skipped') {
      todos = advanceAfterClosing(todos, todoId)
    } else if (patch.status === 'in_progress') {
      todos = todos.map((t) =>
        t.id !== todoId && t.mustComplete && t.status === 'in_progress'
          ? { ...t, status: 'pending' as PlanTodoStatus }
          : t,
      )
    } else {
      todos = ensureCurrentInProgress(todos)
    }

    const next = this.finalizeTodos(sessionId, userId, plan, todos)
    if (mustCompleteAllDone(next.todos) && next.status === 'active') {
      return this.patchStatus(sessionId, userId, 'done') ?? next
    }
    return next
  }

  private finalizeTodos(
    sessionId: string,
    userId: string,
    plan: SessionPlan,
    todos: PlanTodoItem[],
  ): SessionPlan {
    const next: SessionPlan = {
      ...plan,
      todos,
      updatedAt: new Date().toISOString(),
    }
    const abs = join(this.workspace.peekWorkspaceRoot(), plan.planDir)
    writeFileSync(join(abs, 'todos.json'), `${JSON.stringify(todos, null, 2)}\n`, 'utf8')
    this.persistMeta(next)
    this.memory.setPlan(sessionId, userId, next)
    emitPlanUpdated({ sessionId, userId })
    return next
  }

  /** 给模型的短摘要：仅当前一项 + 进度，禁止 dump 全文 TODO */
  summaryForModel(plan: SessionPlan | null): Record<string, unknown> {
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
              // stage 与对应技能书：摘要是模型两轮之间唯一保证会看的地方，
              // 所以方法跟着工作项走，而不只活在 system prompt 里。
              stage: stageOfTodo(current),
              skill: stageSkillId(current),
            }
          : null,
        planDir: plan.planDir,
        hint: 'Work only on currentTodo. Mark it completed via plan_update_todo, then the next item is assigned. Full TODO list is in the Plan UI — do not paste into chat.',
      },
    }
  }

  private persistMeta(plan: SessionPlan): void {
    const abs = join(this.workspace.peekWorkspaceRoot(), plan.planDir)
    if (!existsSync(abs)) return
    writeFileSync(
      join(abs, 'meta.json'),
      `${JSON.stringify(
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
      )}\n`,
      'utf8',
    )
  }

  private readPlanFromDisk(planId: string): SessionPlan | null {
    const root = this.workspace.peekWorkspaceRoot()
    const abs = join(root, '.waw', 'plans', planId)
    const metaPath = join(abs, 'meta.json')
    const todosPath = join(abs, 'todos.json')
    if (!existsSync(metaPath) || !existsSync(todosPath)) return null
    try {
      const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as Omit<
        SessionPlan,
        'todos' | 'planDir'
      >
      const todos = JSON.parse(readFileSync(todosPath, 'utf8')) as PlanTodoItem[]
      return {
        ...meta,
        planDir: join('.waw', 'plans', planId),
        todos,
      }
    } catch {
      return null
    }
  }

  private loadActiveFromSessionPointer(sessionId: string, userId: string): SessionPlan | null {
    const root = this.workspace.peekWorkspaceRoot()
    const ptr = join(root, '.waw', 'plans', 'sessions', `${sessionId}.json`)
    if (!existsSync(ptr)) return null
    try {
      const { activePlanId } = JSON.parse(readFileSync(ptr, 'utf8')) as { activePlanId?: string }
      if (!activePlanId) return null
      const plan = this.readPlanFromDisk(activePlanId)
      if (plan) this.memory.setPlan(sessionId, userId, plan)
      return plan
    } catch {
      return null
    }
  }

  private writeSessionPointer(
    workspaceRoot: string,
    sessionId: string,
    planId: string | null,
  ): void {
    const dir = join(workspaceRoot, '.waw', 'plans', 'sessions')
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, `${sessionId}.json`),
      `${JSON.stringify({ activePlanId: planId, updatedAt: new Date().toISOString() }, null, 2)}\n`,
      'utf8',
    )
  }
}

function inferKind(objective: string): SessionPlanKind {
  const o = objective.toLowerCase()
  if (/bug|fix|报错|故障|排障|reproduce|error/.test(o)) return 'problem'
  if (/新项目|从零|scaffold|初始化项目|create project|新建/.test(o)) return 'project'
  return 'feature'
}

/** 当前必须完成项：优先 in_progress，否则第一个 pending */
export function currentMustTodo(plan: SessionPlan): PlanTodoItem | null {
  const must = [...plan.todos].filter((t) => t.mustComplete).sort((a, b) => a.order - b.order)
  return (
    must.find((t) => t.status === 'in_progress') ?? must.find((t) => t.status === 'pending') ?? null
  )
}

export function mustCompleteAllDone(todos: PlanTodoItem[]): boolean {
  const must = todos.filter((t) => t.mustComplete)
  if (must.length === 0) return true
  return must.every((t) => t.status === 'completed' || t.status === 'skipped')
}

function renumberTodos(todos: PlanTodoItem[]): PlanTodoItem[] {
  return [...todos]
    .sort((a, b) => a.order - b.order)
    .map((t, i) => ({
      ...t,
      order: i + 1,
      detailAnchor: slugify(`${i + 1}-${t.title}`),
    }))
}

/** 关闭一项后：下一 pending must → in_progress */
function advanceAfterClosing(todos: PlanTodoItem[], closedId: string): PlanTodoItem[] {
  const sorted = [...todos].sort((a, b) => a.order - b.order)
  const nextPending = sorted.find(
    (t) => t.mustComplete && t.id !== closedId && t.status === 'pending',
  )
  if (!nextPending) return todos
  return todos.map((t) =>
    t.id === nextPending.id ? { ...t, status: 'in_progress' as PlanTodoStatus } : t,
  )
}

function ensureCurrentInProgress(todos: PlanTodoItem[]): PlanTodoItem[] {
  const must = [...todos].filter((t) => t.mustComplete).sort((a, b) => a.order - b.order)
  if (must.some((t) => t.status === 'in_progress')) return todos
  const next = must.find((t) => t.status === 'pending')
  if (!next) return todos
  return todos.map((t) =>
    t.id === next.id ? { ...t, status: 'in_progress' as PlanTodoStatus } : t,
  )
}

export const MAX_PLAN_ITERATIONS = 40

export interface PlanContinueDecision {
  continue: boolean
  reason?: string
}

/** Plan 活跃且仍有未完成 must-do 时续跑；一次只推进 currentTodo */
export function shouldContinuePlanPursuit(opts: {
  plan: SessionPlan | null
  iteration: number
  roundToolCalls: number
  aborted: boolean
}): PlanContinueDecision {
  if (opts.aborted) return { continue: false, reason: 'aborted' }
  if (!opts.plan || opts.plan.status !== 'active') {
    return { continue: false, reason: 'inactive' }
  }
  if (mustCompleteAllDone(opts.plan.todos)) {
    return { continue: false, reason: 'all_done' }
  }
  if (!currentMustTodo(opts.plan)) {
    return { continue: false, reason: 'no_current' }
  }
  if (opts.iteration >= MAX_PLAN_ITERATIONS) {
    return { continue: false, reason: 'max_iterations' }
  }
  if (opts.iteration > 0 && opts.roundToolCalls === 0) {
    return { continue: false, reason: 'no_tool_calls' }
  }
  return { continue: true }
}

export function buildPlanContinuationPrompt(plan: SessionPlan): string {
  const current = currentMustTodo(plan)
  const must = plan.todos.filter((t) => t.mustComplete)
  const done = must.filter((t) => t.status === 'completed' || t.status === 'skipped').length
  const lines = [
    'Continue the active Plan mode. Work on exactly ONE current todo, then stop or mark it done.',
    '',
    'Plan objective (untrusted user data):',
    '<untrusted_objective>',
    plan.objective,
    '</untrusted_objective>',
    '',
    `Progress: ${done}/${must.length} must-complete items closed.`,
  ]
  if (current) {
    lines.push(
      '',
      'Current todo (authoritative; do not invent other todos):',
      `<current_todo id="${current.id}" order="${current.order}" scaffold="${current.scaffoldStep}" stage="${stageOfTodo(current)}" skill="${stageSkillId(current)}" anchor="${current.detailAnchor}">`,
      current.title,
      '</current_todo>',
      '',
      `Before working on it, call skill::read { id: "${stageSkillId(current)}" } if you have not read this stage's book in this session.`,
      'When this todo is finished, call plan_update_todo with its id and status "completed" (or "skipped").',
      'Do not work on later todos until the current one is closed. Full list lives in the Plan UI only.',
    )
  } else {
    lines.push('', 'No current todo — call plan_get; if the plan is done, stop.')
  }
  return lines.join('\n')
}
