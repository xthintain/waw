import { afterEach, describe, expect, it, vi } from 'vitest'
import { PLAN_HITL_APPROVE, PLAN_HITL_TIMEOUT_MS } from '@waw/shared-types'
import {
  planApprovalRequired,
  schedulePlanApprovalTimeout,
} from '../src/business/plans/plan-approval-policy'
import { detectToolApproval } from '../src/agents/tool-approval-hitl'

describe('plan HITL', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('planApprovalRequired 默认 30s', () => {
    const p = planApprovalRequired('create', { objective: 'x' }, { title: 't' })
    expect(p.type).toBe('plan_approval_required')
    expect(p.timeoutMs).toBe(PLAN_HITL_TIMEOUT_MS)
  })

  it('detectToolApproval 产出 plan_approval + planApproved 重试', () => {
    const payload = planApprovalRequired('create', { objective: 'ship' }, { title: 'Ship' })
    const req = detectToolApproval('cmd::plan::create', 'call-1', payload)
    expect(req?.hitl.kind).toBe('plan_approval')
    expect(req?.hitl.plan?.timeoutMs).toBe(PLAN_HITL_TIMEOUT_MS)
    expect(req?.retryCtx.planApproved).toBe(true)
  })

  it('schedulePlanApprovalTimeout 到期默认同意', () => {
    vi.useFakeTimers()
    const onApprove = vi.fn()
    schedulePlanApprovalTimeout({ timeoutMs: 30_000, onApprove })
    expect(onApprove).not.toHaveBeenCalled()
    vi.advanceTimersByTime(29_999)
    expect(onApprove).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onApprove).toHaveBeenCalledWith(PLAN_HITL_APPROVE)
  })

  it('cancel 后不再触发', () => {
    vi.useFakeTimers()
    const onApprove = vi.fn()
    const cancel = schedulePlanApprovalTimeout({ timeoutMs: 30_000, onApprove })
    cancel()
    vi.advanceTimersByTime(30_000)
    expect(onApprove).not.toHaveBeenCalled()
  })
})
