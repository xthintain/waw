import type { SessionPlan } from '@waw/shared-types'

/** 前端 plan 缓存：权威在 agent-service，经 plan_updated / memory_sync 同步 */
let cachedPlan: SessionPlan | null = null

export function readPlan(): SessionPlan | null {
  return cachedPlan ? structuredClone(cachedPlan) : null
}

export function syncPlanFromServer(plan: SessionPlan | null | undefined): void {
  cachedPlan = plan ? structuredClone(plan) : null
}

/** 发送前确认：仅 active Plan（paused/done/cleared 不弹） */
export function isPlanActiveForSendConfirm(plan: SessionPlan | null | undefined): boolean {
  return Boolean(plan && plan.status === 'active')
}

export function formatPlanStatusMessage(plan: SessionPlan | null): string {
  if (!plan || plan.status === 'cleared') return '当前无活跃 Plan'
  const must = plan.todos.filter((t) => t.mustComplete)
  const done = must.filter((t) => t.status === 'completed').length
  const status =
    plan.status === 'done'
      ? '已完成'
      : plan.status === 'paused'
        ? '已暂停'
        : plan.status === 'active'
          ? '进行中'
          : plan.status
  return [
    `Plan：${plan.title}`,
    `类型：${plan.kind} · ${status}`,
    `必须完成：${done}/${must.length}`,
    `目录：${plan.planDir}`,
  ].join('\n')
}

// —— 发送前确认的「已同意」持久化标记 ——
// 目的：用户对某个 active plan 的「发送前确认」点过一次「继续」后，刷新页面 / 重新部署不再反复征求。
// 判定粒度（方案 A）：同一 planId 且「当前进行中 todoId」相同时免弹；当前项推进到下一 todo 时重新确认一次。
// 存储：localStorage（跨刷新 / 跨部署保留，属临时持久化；随浏览器会话存活）。

const PLAN_ACK_KEY = 'waw.planSendAck'

interface PlanSendAck {
  planId: string
  /** 确认时所处的「当前进行中 todoId」；无进行中项时为空字符串 */
  currentTodoId: string
  ackedAt: string
}

function currentInProgressId(plan: SessionPlan): string {
  const must = plan.todos.filter((t) => t.mustComplete)
  const cur = must.find((t) => t.status === 'in_progress')
  return cur?.id ?? ''
}

function readAck(): PlanSendAck | null {
  try {
    const raw = localStorage.getItem(PLAN_ACK_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as PlanSendAck
    if (!parsed || typeof parsed.planId !== 'string') return null
    return parsed
  } catch {
    return null
  }
}

function writeAck(ack: PlanSendAck | null): void {
  try {
    if (ack) localStorage.setItem(PLAN_ACK_KEY, JSON.stringify(ack))
    else localStorage.removeItem(PLAN_ACK_KEY)
  } catch {
    // localStorage 不可用（隐私模式等）时降级：不持久化，每次仍弹（原行为）
  }
}

/**
 * 当前 active plan 发送前是否已获用户「继续」确认。
 * 判定：planId 相同 + 当前进行中 todoId 相同 + plan 仍为 active。
 */
export function hasAcknowledgedPlanSendConfirm(plan: SessionPlan | null | undefined): boolean {
  if (!plan || plan.status !== 'active') return false
  const ack = readAck()
  if (!ack) return false
  if (ack.planId !== plan.id) return false
  return ack.currentTodoId === currentInProgressId(plan)
}

/** 记录用户对当前 active plan 的「继续发送」确认。 */
export function acknowledgePlanSendConfirm(plan: SessionPlan | null | undefined): void {
  if (!plan || plan.status !== 'active') return
  writeAck({
    planId: plan.id,
    currentTodoId: currentInProgressId(plan),
    ackedAt: new Date().toISOString(),
  })
}

/** 清除发送前确认标记（plan 清除 / 完成 / 暂停时调用，避免旧标记误免弹）。 */
export function clearPlanSendAck(): void {
  writeAck(null)
}
