// Plan 工具审批 payload（模型调用 plan_create / plan_update_todo 须 HITL）。
import { PLAN_HITL_APPROVE, PLAN_HITL_TIMEOUT_MS } from '@desktop/shared-types'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('plan-approval-policy', 'run', 'basic')

export const PLAN_APPROVAL_REQUIRED = 'plan_approval_required' as const

export interface PlanApprovalRequiredPayload {
  type: typeof PLAN_APPROVAL_REQUIRED
  action: 'create' | 'update_todo' | 'delete_todo' | 'clear'
  planId?: string
  title?: string
  timeoutMs: number
  /** 审批通过后重放用的原始参数 */
  args: Record<string, unknown>
}

export function isPlanApprovalRequiredPayload(v: unknown): v is PlanApprovalRequiredPayload {
  if (!v || typeof v !== 'object') return false
  const o = v as Record<string, unknown>
  const actions = new Set(['create', 'update_todo', 'delete_todo', 'clear'])
  return o.type === PLAN_APPROVAL_REQUIRED && typeof o.action === 'string' && actions.has(o.action)
}

export function planApprovalRequired(
  action: PlanApprovalRequiredPayload['action'],
  args: Record<string, unknown>,
  extra?: { planId?: string; title?: string },
): PlanApprovalRequiredPayload {
  log.debug({ action, planId: extra?.planId }, 'plan approval required')
  return {
    type: PLAN_APPROVAL_REQUIRED,
    action,
    planId: extra?.planId,
    title: extra?.title,
    timeoutMs: PLAN_HITL_TIMEOUT_MS,
    args,
  }
}

/**
 * Plan HITL：超时默认同意。服务端权威；返回 cancel 以便用户已响应时清 timer。
 * 可注入 timers 便于单测 fake timer。
 */
export function schedulePlanApprovalTimeout(
  opts: {
    timeoutMs?: number
    onApprove: (response: typeof PLAN_HITL_APPROVE) => void
  },
  timers: {
    setTimeout: typeof setTimeout
    clearTimeout: typeof clearTimeout
  } = globalThis,
): () => void {
  const ms = opts.timeoutMs ?? PLAN_HITL_TIMEOUT_MS
  const id = timers.setTimeout(() => {
    log.info({ timeoutMs: ms }, 'plan approval auto-approved (timeout)')
    opts.onApprove(PLAN_HITL_APPROVE)
  }, ms)
  return () => timers.clearTimeout(id)
}
