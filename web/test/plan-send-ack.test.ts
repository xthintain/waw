// plan-store 发送前确认持久化标记单测。
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { SessionPlan } from '@waw/shared-types'
import {
  acknowledgePlanSendConfirm,
  clearPlanSendAck,
  hasAcknowledgedPlanSendConfirm,
} from '../src/lib/slash/plan-store'

function plan(
  id: string,
  status: SessionPlan['status'],
  _inProgressId: string,
  todos: Array<{ id: string; status: string }> = [],
): SessionPlan {
  return {
    id,
    sessionId: 's1',
    kind: 'feature',
    title: 'T',
    objective: 'o',
    status,
    planDir: '.waw/plans/' + id,
    createdAt: 't',
    updatedAt: 't',
    todos: todos.map((t) => ({
      id: t.id,
      order: 1,
      title: 'x',
      mustComplete: true,
      status: t.status as SessionPlan['todos'][number]['status'],
      scaffoldStep: 'fix',
      detailAnchor: 'x',
    })),
  }
}

describe('plan send-confirm ack', () => {
  beforeEach(() => localStorage.clear())
  afterEach(() => localStorage.clear())

  it('未确认时返回 false', () => {
    const p = plan('p1', 'active', 'todoA', [{ id: 'todoA', status: 'in_progress' }])
    expect(hasAcknowledgedPlanSendConfirm(p)).toBe(false)
  })

  it('确认后返回 true 且跨“刷新”（重新读 localStorage）仍为 true', () => {
    const p = plan('p1', 'active', 'todoA', [{ id: 'todoA', status: 'in_progress' }])
    acknowledgePlanSendConfirm(p)
    expect(hasAcknowledgedPlanSendConfirm(p)).toBe(true)
    // 模拟刷新：本地缓存仍在
    expect(hasAcknowledgedPlanSendConfirm(p)).toBe(true)
  })

  it('当前项推进到下一个 todo 后重新确认', () => {
    const p1 = plan('p1', 'active', 'todoA', [{ id: 'todoA', status: 'in_progress' }])
    acknowledgePlanSendConfirm(p1)
    expect(hasAcknowledgedPlanSendConfirm(p1)).toBe(true)
    // 推进到 todoB
    const p2 = plan('p1', 'active', 'todoB', [{ id: 'todoB', status: 'in_progress' }])
    expect(hasAcknowledgedPlanSendConfirm(p2)).toBe(false)
  })

  it('planId 不同（新 plan）不沿用旧标记', () => {
    const p1 = plan('p1', 'active', 'todoA', [{ id: 'todoA', status: 'in_progress' }])
    acknowledgePlanSendConfirm(p1)
    const p2 = plan('p2', 'active', 'todoA', [{ id: 'todoA', status: 'in_progress' }])
    expect(hasAcknowledgedPlanSendConfirm(p2)).toBe(false)
  })

  it('plan 非 active（paused/done/cleared）不视为已确认', () => {
    const p1 = plan('p1', 'active', 'todoA', [{ id: 'todoA', status: 'in_progress' }])
    acknowledgePlanSendConfirm(p1)
    const paused = { ...p1, status: 'paused' as const }
    expect(hasAcknowledgedPlanSendConfirm(paused)).toBe(false)
  })

  it('clearPlanSendAck 后失效', () => {
    const p = plan('p1', 'active', 'todoA', [{ id: 'todoA', status: 'in_progress' }])
    acknowledgePlanSendConfirm(p)
    expect(hasAcknowledgedPlanSendConfirm(p)).toBe(true)
    clearPlanSendAck()
    expect(hasAcknowledgedPlanSendConfirm(p)).toBe(false)
  })
})
