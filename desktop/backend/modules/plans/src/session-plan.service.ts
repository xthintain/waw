// 会话 Plan：权威落盘 .waw/plans/<sessionId>.json（与 TUI 共用），planDir 只做镜像。
//
// 规则本身在 `@waw/plan-core`：这里只负责「读哪份文件、写哪份文件、何时广播」。
// 旧布局（`sessions/<id>.json` 指针 + `<planId>/` 目录）仍可读，读到后会补写
// 会话文件，使下一次读取（本进程或 TUI）都走同一份权威副本。
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type {
  PlanStage,
  PlanTodoItem,
  PlanTodoStatus,
  PlanWeight,
  SessionPlan,
  SessionPlanKind,
  SessionPlanStatus,
} from '@desktop/shared-types'
import {
  PLAN_OBJECTIVE_MAX,
  allMustDone,
  buildTemplateTodos,
  currentTodo,
  decidePlanPursuit,
  deleteTodo as deleteTodoInPlan,
  inferPlanKind,
  mustTodos,
  nextMustTodo,
  setPlanStatus,
  updateTodo as updateTodoInPlan,
} from '@waw/plan-core'
import type { ConversationMemory } from '@desktop/session/conversation-memory'
import type { WorkspaceSettingsService } from '@desktop/settings/workspace-settings.service'
import { emitPlanUpdated } from './plan-event-bus'
import { stageOfTodo, stageSkillId } from './plan-stages'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('session-plan', 'run', 'basic')

export function validatePlanObjective(objective: string): string {
  const t = objective.trim()
  if (!t) throw new Error('plan objective must not be empty')
  if (t.length > PLAN_OBJECTIVE_MAX) {
    throw new Error(`plan objective must be at most ${PLAN_OBJECTIVE_MAX} characters`)
  }
  return t
}

/** Session ids are UUIDs; keep the file name path-safe. Mirrors TUI's sessionKey. */
function sessionKey(id: string): string {
  return /^[a-zA-Z0-9_-]{1,64}$/.test(id) ? id : 'current'
}

const canonicalPath = (root: string, sessionId: string): string =>
  join(root, '.waw', 'plans', `${sessionKey(sessionId)}.json`)

const legacyPointerPath = (root: string, sessionId: string): string =>
  join(root, '.waw', 'plans', 'sessions', `${sessionId}.json`)

/** Write through a sibling temp file, so a reader never sees a half file. */
function writeJsonAtomic(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  renameSync(tmp, file)
}

/**
 * Read and parse a JSON file, quarantining one we cannot parse.
 *
 * A missing file is normal. A file that exists but does not parse is evidence
 * (crash mid-write, hand edit, another program), so it is renamed beside the
 * original instead of being silently overwritten by the next write.
 */
function readJsonQuarantining<T>(file: string): T | null {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return null
  }
  try {
    return JSON.parse(text) as T
  } catch {
    try {
      renameSync(file, `${file}.corrupt-${Date.now()}`)
    } catch {
      /* quarantine is best-effort; never fail the read because of it */
    }
    log.warn({ file }, 'plan file is not valid JSON; quarantined')
    return null
  }
}

function readCanonicalPlan(root: string, sessionId: string): SessionPlan | null {
  const plan = readJsonQuarantining<SessionPlan>(canonicalPath(root, sessionId))
  if (!plan || typeof plan.id !== 'string' || !Array.isArray(plan.todos)) return null
  return plan
}

function readLegacyPointer(root: string, sessionId: string): SessionPlan | null {
  const pointer = readJsonQuarantining<{ activePlanId?: string }>(
    legacyPointerPath(root, sessionId),
  )
  const planId = pointer?.activePlanId
  if (!planId || !/^[a-zA-Z0-9_-]+$/.test(planId)) return null
  const abs = join(root, '.waw', 'plans', planId)
  const meta = readJsonQuarantining<Omit<SessionPlan, 'todos' | 'planDir'>>(join(abs, 'meta.json'))
  const todos = readJsonQuarantining<PlanTodoItem[]>(join(abs, 'todos.json'))
  if (!meta || !todos) return null
  return { ...meta, planDir: join('.waw', 'plans', planId), todos }
}

function planMeta(plan: SessionPlan): Omit<SessionPlan, 'todos' | 'planDir'> {
  return {
    id: plan.id,
    sessionId: plan.sessionId,
    kind: plan.kind,
    ...(plan.weight ? { weight: plan.weight } : {}),
    title: plan.title,
    objective: plan.objective,
    status: plan.status,
    createdAt: plan.createdAt,
    updatedAt: plan.updatedAt,
  }
}

function buildPlanMarkdown(opts: {
  kind: SessionPlanKind
  weight?: PlanWeight
  title: string
  objective: string
  todos: PlanTodoItem[]
}): string {
  const lines = [
    `# ${opts.title}`,
    '',
    `- kind: \`${opts.kind}\``,
    `- weight: \`${opts.weight ?? 'standard'}\``,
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
    const plan = this.loadPlan(sessionId) ?? (cached?.status === 'cleared' ? null : cached)
    if (plan !== cached) this.memory.setPlan(sessionId, userId, plan)
    log.debug({ sessionId, userId, planId: plan?.id ?? null }, 'plan get')
    return plan
  }

  create(opts: {
    sessionId: string
    userId: string
    objective: string
    kind?: SessionPlanKind
    weight?: PlanWeight
    title?: string
    /** 用户 slash / 已批准：跳过「未审批」语义（工具层处理 HITL） */
  }): SessionPlan {
    log.info(
      { sessionId: opts.sessionId, userId: opts.userId, objLen: opts.objective?.length ?? 0 },
      'plan create start',
    )
    const objective = validatePlanObjective(opts.objective)
    const kind = opts.kind ?? inferPlanKind(objective)
    const weight = opts.weight ?? 'standard'
    const title = (opts.title?.trim() || objective.slice(0, 80)).trim()
    const id = randomUUID().replace(/-/g, '').slice(0, 16)
    const root = this.workspace.peekWorkspaceRoot()
    const planDirRel = join('.waw', 'plans', id)

    // agent-service ships no spec tools and no `waw-spec-*` books, so a plan
    // must not name them: no capability contributes rows here, and plan-core
    // falls back to its plain six-step feature template. The TUI passes its
    // spec module's rows instead.
    const todos = buildTemplateTodos(kind, weight)

    const now = new Date().toISOString()
    const plan: SessionPlan = {
      id,
      sessionId: opts.sessionId,
      kind,
      weight,
      title,
      objective,
      status: 'active',
      todos,
      planDir: planDirRel,
      createdAt: now,
      updatedAt: now,
    }

    this.writeCanonical(plan)
    this.writePlanDir(plan, { withMarkdown: true })
    this.writeSessionPointer(root, opts.sessionId, id)
    this.memory.setPlan(opts.sessionId, opts.userId, plan)
    emitPlanUpdated({ sessionId: opts.sessionId, userId: opts.userId })
    log.info(
      { sessionId: opts.sessionId, userId: opts.userId, planId: id, kind, weight },
      'plan created',
    )
    return plan
  }

  patchStatus(sessionId: string, userId: string, status: SessionPlanStatus): SessionPlan | null {
    const plan = this.get(sessionId, userId)
    if (!plan) return null
    const result = setPlanStatus(plan, status)
    if (!result.ok) return null

    if (status === 'cleared') {
      const cleared: SessionPlan = { ...result.plan, updatedAt: new Date().toISOString() }
      this.writeCanonical(cleared, sessionId)
      this.writePlanDir(cleared)
      this.writeSessionPointer(this.workspace.peekWorkspaceRoot(), sessionId, null)
      this.memory.setPlan(sessionId, userId, null)
      emitPlanUpdated({ sessionId, userId })
      log.debug({ sessionId, userId, planId: plan.id, status }, 'plan status patched')
      return null
    }

    const next = this.persist(sessionId, userId, result.plan)
    log.debug({ sessionId, userId, planId: plan.id, status }, 'plan status patched')
    return next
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
    patch: { title?: string; status?: PlanTodoStatus; stage?: PlanStage },
  ): SessionPlan | null {
    return this.patchTodo(sessionId, userId, todoId, patch)
  }

  deleteTodo(sessionId: string, userId: string, todoId: string): SessionPlan | null {
    const plan = this.get(sessionId, userId)
    if (!plan) return null
    const result = deleteTodoInPlan(plan, todoId)
    if (!result.ok) {
      log.warn({ sessionId, userId, todoId, err: result.error }, 'plan todo delete rejected')
      throw new Error(result.error)
    }
    log.debug({ sessionId, userId, planId: plan.id, todoId }, 'plan todo deleted')
    return this.persist(sessionId, userId, result.plan)
  }

  clear(sessionId: string, userId: string): null {
    this.patchStatus(sessionId, userId, 'cleared')
    return null
  }

  private patchTodo(
    sessionId: string,
    userId: string,
    todoId: string,
    patch: { title?: string; status?: PlanTodoStatus; stage?: PlanStage },
  ): SessionPlan | null {
    const plan = this.get(sessionId, userId)
    if (!plan) return null
    const result = updateTodoInPlan(plan, {
      todoId,
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.status ? { status: patch.status } : {}),
      ...(patch.stage ? { stage: patch.stage } : {}),
    })
    if (!result.ok) {
      log.warn({ sessionId, userId, todoId, err: result.error }, 'plan todo update rejected')
      throw new Error(result.error)
    }
    return this.persist(sessionId, userId, result.plan)
  }

  /** 给模型的短摘要：仅当前一项 + 进度，禁止 dump 全文 TODO */
  summaryForModel(plan: SessionPlan | null): Record<string, unknown> {
    if (!plan) return { plan: null }
    const must = mustTodos(plan.todos)
    const done = must.filter((t) => t.status === 'completed' || t.status === 'skipped').length
    const current = currentTodo(plan.todos)
    return {
      plan: {
        id: plan.id,
        kind: plan.kind,
        weight: plan.weight ?? 'standard',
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
        hint: 'Work only on currentTodo. Mark it completed via cmd::plan::update_todo, then the next item is assigned. Full TODO list is in the Plan UI — do not paste into chat.',
      },
    }
  }

  /** 读会话权威副本；缺失时回退旧指针布局，并把读到的计划补写为会话副本。 */
  private loadPlan(sessionId: string): SessionPlan | null {
    const root = this.workspace.peekWorkspaceRoot()
    const canonical = readCanonicalPlan(root, sessionId)
    if (canonical) return canonical.status === 'cleared' ? null : canonical

    const legacy = readLegacyPointer(root, sessionId)
    if (!legacy || legacy.status === 'cleared') return null
    writeJsonAtomic(canonicalPath(root, sessionId), legacy)
    log.info({ sessionId, planId: legacy.id }, 'plan migrated from pointer layout to session file')
    return legacy
  }

  private persist(sessionId: string, userId: string, plan: SessionPlan): SessionPlan {
    const next: SessionPlan = { ...plan, updatedAt: new Date().toISOString() }
    // The file is keyed by the session the request is for, not by whatever
    // `plan.sessionId` a migrated legacy file happened to carry.
    this.writeCanonical(next, sessionId)
    this.writePlanDir(next)
    this.memory.setPlan(sessionId, userId, next)
    emitPlanUpdated({ sessionId, userId })
    return next
  }

  private writeCanonical(plan: SessionPlan, sessionId = plan.sessionId): void {
    writeJsonAtomic(canonicalPath(this.workspace.peekWorkspaceRoot(), sessionId), plan)
  }

  /**
   * 旧布局镜像：`<planId>/{meta,todos}.json`（create 时再加 plan.md）。
   *
   * 权威副本是会话文件；镜像只为已部署的旧读取方与 `planDir` 链接保留，
   * 迁移结束后可以整体删除。
   */
  private writePlanDir(plan: SessionPlan, opts: { withMarkdown?: boolean } = {}): void {
    const abs = join(this.workspace.peekWorkspaceRoot(), plan.planDir)
    mkdirSync(abs, { recursive: true })
    if (opts.withMarkdown) {
      writeFileSync(join(abs, 'plan.md'), buildPlanMarkdown(plan), 'utf8')
    }
    writeJsonAtomic(join(abs, 'meta.json'), planMeta(plan))
    writeJsonAtomic(join(abs, 'todos.json'), plan.todos)
  }

  private writeSessionPointer(
    workspaceRoot: string,
    sessionId: string,
    planId: string | null,
  ): void {
    writeJsonAtomic(legacyPointerPath(workspaceRoot, sessionId), {
      activePlanId: planId,
      updatedAt: new Date().toISOString(),
    })
  }
}

/** 兼容旧调用点：取计划里唯一进行中的 must-do 叶子。 */
export function currentMustTodo(plan: SessionPlan): PlanTodoItem | null {
  return currentTodo(plan.todos)
}

export function mustCompleteAllDone(todos: PlanTodoItem[]): boolean {
  const must = mustTodos(todos)
  return must.length === 0 || allMustDone(todos)
}

export { MAX_PLAN_ITERATIONS } from '@waw/plan-core'

export interface PlanContinueDecision {
  continue: boolean
  reason?: string
  /** The only work left is the plan's explicit end (every must todo is closed). */
  close?: boolean
  /** The last round only talked; inject the prose-only correction prompt. */
  retry?: boolean
}

/** Plan 活跃且仍有未完成 must-do 时续跑；条件本身在 plan-core。 */
export function shouldContinuePlanPursuit(opts: {
  plan: SessionPlan | null
  iteration: number
  roundToolCalls: number
  /** Prose-only corrections already spent this run (see MAX_IDLE_RETRIES). */
  idleRetries?: number
  aborted: boolean
}): PlanContinueDecision {
  if (opts.aborted) return { continue: false, reason: 'aborted' }
  const decision = decidePlanPursuit({
    plan: opts.plan,
    iteration: opts.iteration,
    roundToolCalls: opts.roundToolCalls,
    idleRetries: opts.idleRetries,
  })
  return decision.pursue
    ? {
        continue: true,
        ...(decision.close ? { close: true } : {}),
        ...(decision.retry ? { retry: true } : {}),
      }
    : { continue: false, reason: decision.reason }
}

export function buildPlanContinuationPrompt(plan: SessionPlan): string {
  const current = nextMustTodo(plan.todos)
  const must = mustTodos(plan.todos)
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
      'When this todo is finished, call cmd::plan::update_todo with its id and status "completed" (or "skipped").',
      'Do not work on later todos until the current one is closed. Full list lives in the Plan UI only.',
    )
  } else {
    lines.push('', 'No current todo — call cmd::plan::get; if the plan is done, stop.')
  }
  return lines.join('\n')
}
