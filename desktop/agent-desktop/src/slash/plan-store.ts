import type { SessionPlan } from '@waw/shared-types'
import { isOlderUpdate } from './updated-at'

/**
 * 前端 plan 缓存：权威在 agent-service，经 plan_updated / memory_sync 同步。
 * 按 sessionId 分键存储，避免多会话间 plan 互相覆盖（切会话不串 plan）。
 */
const cachedPlans = new Map<string, SessionPlan>()
let version = 0
const listeners = new Set<() => void>()

function emit(): void {
  version += 1
  for (const listener of listeners) listener()
}

export function subscribePlans(onStoreChange: () => void): () => void {
  listeners.add(onStoreChange)
  return () => {
    listeners.delete(onStoreChange)
  }
}

export function getPlanStoreVersion(): number {
  return version
}

export function readPlan(sessionId?: string | null): SessionPlan | null {
  // 无指定会话（slash get 等历史调用）：返回最近一次同步的任一会话 plan。
  // Map 的插入顺序不是更新时间——切换过的会话可能最后写入却是旧 plan；按
  // updatedAt 取最新，缺时间戳时以插入顺序兜底（面板还会被 plan_updated 纠正）。
  if (!sessionId || sessionId === 'new') {
    let latest: SessionPlan | null = null
    for (const plan of cachedPlans.values()) {
      if (!latest || isOlderUpdate(latest.updatedAt, plan.updatedAt)) latest = plan
    }
    return latest ? structuredClone(latest) : null
  }
  const plan = cachedPlans.get(sessionId)
  return plan ? structuredClone(plan) : null
}

export function syncPlanFromServer(
  sessionId: string | undefined | null,
  plan: SessionPlan | null | undefined,
): void {
  if (!sessionId || sessionId === 'new') {
    return
  }
  if (plan) {
    // A connect snapshot and a replayed frame race; the plan's own timestamp
    // decides, not arrival order.
    if (isOlderUpdate(plan.updatedAt, cachedPlans.get(sessionId)?.updatedAt)) return
    cachedPlans.set(sessionId, structuredClone(plan))
  } else {
    cachedPlans.delete(sessionId)
  }
  emit()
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
 * 判断当前 plan 是否已确认过发送前确认（planId + 当前进行中 todoId 均相同）。
 * 仅 active 状态参与确认；paused/done/cleared 不视为已确认（需重新确认）。
 */
export function hasAcknowledgedPlanSendConfirm(plan: SessionPlan): boolean {
  if (plan.status !== 'active') return false
  const ack = readAck()
  if (!ack) return false
  return ack.planId === plan.id && ack.currentTodoId === currentInProgressId(plan)
}

/**
 * 用户点了「继续」：记录 planId + 当前进行中 todoId。
 */
export function acknowledgePlanSendConfirm(plan: SessionPlan): void {
  writeAck({
    planId: plan.id,
    currentTodoId: currentInProgressId(plan),
    ackedAt: new Date().toISOString(),
  })
}

/**
 * plan 被清除 / 结束 / 或当前项推进时清掉 ack，下次发送前需重新确认。
 */
export function clearPlanSendAck(): void {
  writeAck(null)
}
