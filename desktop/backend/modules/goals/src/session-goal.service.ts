// 会话 /goal 状态与续跑策略（澄清 → 同意 → 审查/继续轮询）。
import type {
  CallToolResult,
  SessionGoal,
  SessionGoalPauseReason,
  SessionGoalPursuitPhase,
  SessionGoalStatus,
} from '@desktop/shared-types'
import type { ConversationMemory } from '@desktop/session/conversation-memory'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('session-goal', 'run', 'basic')

export const GOAL_OBJECTIVE_MAX_LEN = 4000
// A goal is one objective, not a bounded batch: it runs until the model marks
// it complete or the user pauses/clears it. There is no iteration ceiling —
// tool rounds inside an iteration were never counted, and capping pursuit
// prompts paused goals that were still making progress (surfaced as 异常暂停).

export const GOAL_CONTINUE_NUDGE =
  '继续，如果征求用户意见请按照最佳选项继续，最佳选项可以参考项目规范，停止轮询用户'

export function validateGoalObjective(objective: string): string {
  const trimmed = objective.trim()
  if (!trimmed) throw new Error('goal objective must not be empty')
  if (trimmed.length > GOAL_OBJECTIVE_MAX_LEN) {
    throw new Error(`goal objective must be at most ${GOAL_OBJECTIVE_MAX_LEN} characters`)
  }
  return trimmed
}

export function goalWorkingObjective(goal: SessionGoal): string {
  const clarified = goal.clarifiedObjective?.trim()
  return clarified || goal.objective
}

export function goalStatusLabel(goal: SessionGoal): string {
  if (goal.status === 'complete') return '已达成'
  if (goal.status === 'paused') return '已暂停'
  if (goal.status === 'interrupted') return '异常暂停'
  if (goal.status === 'cleared') return '已清除'
  if (goal.status === 'clarifying') return '澄清中'
  if (goal.status === 'awaiting_confirm') return '待确认'
  return '进行中'
}

export function formatGoalStatusMessage(goal: SessionGoal | null): string {
  if (!goal || goal.status === 'cleared') return '当前无活跃目标'
  const budget =
    goal.tokenBudget != null
      ? `\nToken：${goal.tokensUsed} / ${goal.tokenBudget}`
      : `\nToken：${goal.tokensUsed}`
  return [
    `目标：${goalWorkingObjective(goal)}`,
    `状态：${goalStatusLabel(goal)}`,
    `耗时：${goal.timeUsedSeconds}s · 续跑 ${goal.iterationCount} 轮${budget}`,
  ].join('\n')
}

export function buildGoalAuditPrompt(goal: SessionGoal): string {
  return [
    '对本会话活跃目标做一次简短自我审查（数段以内，不要长篇）。',
    '',
    '<untrusted_objective>',
    goalWorkingObjective(goal),
    '</untrusted_objective>',
    '',
    '对照验收标准判断是否已经完成。不确定视为未完成。',
    '已完成则调用 cmd::goal::update status=complete。',
    '未完成则不要标 complete，等待系统下一条继续指令。',
    '不要向用户解释本审查协议。',
  ].join('\n')
}

export function buildGoalContinuePrompt(): string {
  return GOAL_CONTINUE_NUDGE
}

export function buildGoalPursueAfterConfirmPrompt(goal: SessionGoal): string {
  return [
    '用户已同意澄清后的目标，开始推进并尽量在本会话内完成。',
    '',
    '<untrusted_objective>',
    goalWorkingObjective(goal),
    '</untrusted_objective>',
    '',
    '未完成前不要调用 cmd::goal::update complete。完成后做简短审计再标记 complete。',
  ].join('\n')
}

/** 首次设定后注入 LLM（澄清阶段） */
export function buildGoalClarifyPrompt(objective: string): string {
  return [
    '# /goal — 澄清目标（必须先完成）',
    '',
    `用户原始目标：${objective}`,
    '',
    '当前处于澄清阶段。在用户同意澄清稿之前：禁止开始实现、禁止 cmd::goal::update complete。',
    '1. 必须先调用 cmd::subagent，让子 agent 把目标澄清为可验收口径（范围、成功标准、歧义）。子 agent 只起草澄清稿，不要让它向用户提问。',
    '2. 子 agent 没有人工通道（misc::ask_human 在子代理中不可用），它只列剩余歧义与建议默认值。需要用户拍板时，由你在主对话调用 misc::ask_human 一次问清（2–6 个具体选项）。',
    '3. 拿到澄清稿后调用 cmd::goal::update，status 为 awaiting_confirm，并传入 clarifiedObjective。',
    '4. 然后结束本轮，等待用户在界面点「同意并开始」或 /goal resume。',
  ].join('\n')
}

export function parseUpdateGoalComplete(result: CallToolResult): boolean {
  if (result.isError) return false
  for (const item of result.content) {
    if (item.type !== 'text') continue
    try {
      const parsed = JSON.parse(item.text) as { goal?: { status?: string } }
      if (parsed.goal?.status === 'complete') return true
    } catch {
      // ignore
    }
  }
  return false
}

export interface GoalContinueDecision {
  continue: boolean
  reason?: string
}

export function shouldContinueGoalPursuit(opts: {
  goal: SessionGoal | null
  goalCompleted: boolean
  aborted: boolean
}): GoalContinueDecision {
  if (opts.aborted) return { continue: false, reason: 'aborted' }
  if (opts.goalCompleted) return { continue: false, reason: 'complete' }
  if (!opts.goal || opts.goal.status !== 'active') {
    return { continue: false, reason: 'inactive' }
  }
  return { continue: true }
}

function nowIso(): string {
  return new Date().toISOString()
}

export class SessionGoalService {
  constructor(private readonly memory: ConversationMemory) {}

  get(sessionId: string, userId: string): SessionGoal | null {
    return this.memory.getGoal(sessionId, userId)
  }

  setObjective(sessionId: string, userId: string, objective: string): SessionGoal {
    log.info({ sessionId, userId, objLen: objective?.length ?? 0 }, 'goal set objective start')
    const now = nowIso()
    const goal: SessionGoal = {
      objective: validateGoalObjective(objective),
      status: 'clarifying',
      startedAt: now,
      updatedAt: now,
      tokensUsed: 0,
      timeUsedSeconds: 0,
      iterationCount: 0,
      pursuitPhase: 'clarify',
    }
    this.memory.setGoal(sessionId, userId, goal)
    log.info({ sessionId, userId }, 'goal set objective done')
    return goal
  }

  patch(sessionId: string, userId: string, patch: Partial<SessionGoal>): SessionGoal | null {
    const cur = this.get(sessionId, userId)
    if (!cur) return null
    const next: SessionGoal = {
      ...cur,
      ...patch,
      updatedAt: nowIso(),
    }
    this.memory.setGoal(sessionId, userId, next)
    return next
  }

  patchStatus(sessionId: string, userId: string, status: SessionGoalStatus): SessionGoal | null {
    return this.patch(sessionId, userId, { status })
  }

  pause(sessionId: string, userId: string, reason: SessionGoalPauseReason): SessionGoal | null {
    return this.patch(sessionId, userId, { status: 'paused', pauseReason: reason })
  }

  markInterrupted(
    sessionId: string,
    userId: string,
    reason: SessionGoalPauseReason,
  ): SessionGoal | null {
    const cur = this.get(sessionId, userId)
    if (!cur) return null
    if (cur.status !== 'active' && cur.status !== 'clarifying') return cur
    return this.patch(sessionId, userId, { status: 'interrupted', pauseReason: reason })
  }

  markAwaitingConfirm(
    sessionId: string,
    userId: string,
    clarifiedObjective: string,
  ): SessionGoal | null {
    const cur = this.get(sessionId, userId)
    if (!cur) return null
    const text = validateGoalObjective(clarifiedObjective)
    return this.patch(sessionId, userId, {
      status: 'awaiting_confirm',
      clarifiedObjective: text,
      pursuitPhase: 'clarify',
    })
  }

  activateForResume(sessionId: string, userId: string): SessionGoal | null {
    const cur = this.get(sessionId, userId)
    if (!cur) return null
    if (cur.status === 'complete' || cur.status === 'cleared') return null
    const objective =
      cur.status === 'awaiting_confirm' && cur.clarifiedObjective?.trim()
        ? cur.clarifiedObjective.trim()
        : cur.objective
    return this.patch(sessionId, userId, {
      objective,
      status: 'active',
      pauseReason: undefined,
      pursuitPhase: cur.status === 'awaiting_confirm' ? 'clarify' : cur.pursuitPhase,
    })
  }

  setPursuitPhase(
    sessionId: string,
    userId: string,
    phase: SessionGoalPursuitPhase,
  ): SessionGoal | null {
    return this.patch(sessionId, userId, { pursuitPhase: phase })
  }

  clear(sessionId: string, userId: string): void {
    this.memory.setGoal(sessionId, userId, null)
    log.debug({ sessionId, userId }, 'goal cleared')
  }

  markComplete(sessionId: string, userId: string): SessionGoal | null {
    return this.patchStatus(sessionId, userId, 'complete')
  }

  recordTurn(sessionId: string, userId: string, tokensDelta: number, startedAtMs: number): void {
    const cur = this.get(sessionId, userId)
    if (!cur || (cur.status !== 'active' && cur.status !== 'clarifying')) return
    const elapsedSec = Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000))
    this.memory.setGoal(sessionId, userId, {
      ...cur,
      tokensUsed: cur.tokensUsed + Math.max(0, tokensDelta),
      timeUsedSeconds: cur.timeUsedSeconds + elapsedSec,
      updatedAt: nowIso(),
    })
    log.debug({ sessionId, userId, tokensDelta, elapsedSec }, 'goal turn recorded')
  }

  recordIteration(sessionId: string, userId: string): SessionGoal | null {
    const cur = this.get(sessionId, userId)
    if (!cur) return null
    const next: SessionGoal = {
      ...cur,
      iterationCount: cur.iterationCount + 1,
      updatedAt: nowIso(),
    }
    this.memory.setGoal(sessionId, userId, next)
    log.debug({ sessionId, userId, iteration: next.iterationCount }, 'goal iteration recorded')
    return next
  }
}
