import { useEffect, useRef, useState } from 'react'
import { Modal } from '../models/ModelHubUi'
import {
  PLAN_HITL_APPROVE,
  PLAN_HITL_DENY,
  PLAN_HITL_TIMEOUT_MS,
  type PendingHitl,
} from '@waw/shared-types'

export function PlanApprovalModal({
  pending,
  onRespond,
}: {
  pending: PendingHitl
  onRespond: (response: string) => void
}) {
  const timeoutMs = pending.plan?.timeoutMs ?? PLAN_HITL_TIMEOUT_MS
  const [leftMs, setLeftMs] = useState(timeoutMs)
  const settled = useRef(false)

  const respond = (response: string) => {
    if (settled.current) return
    settled.current = true
    onRespond(response)
  }

  useEffect(() => {
    settled.current = false
    setLeftMs(timeoutMs)
    const started = Date.now()
    const id = window.setInterval(() => {
      const remain = Math.max(0, timeoutMs - (Date.now() - started))
      setLeftMs(remain)
      if (remain <= 0) {
        window.clearInterval(id)
        respond(PLAN_HITL_APPROVE)
      }
    }, 500)
    return () => window.clearInterval(id)
  }, [pending.callId, timeoutMs])

  const secs = Math.ceil(leftMs / 1000)
  const action =
    pending.plan?.action === 'update_todo'
      ? '更新 TODO'
      : pending.plan?.action === 'delete_todo'
        ? '删除 TODO'
        : pending.plan?.action === 'clear'
          ? '清除 Plan'
          : '创建 Plan'
  const title = pending.plan?.title

  return (
    <Modal
      title="Plan 模式审批"
      subtitle={`模型请求${action}。${secs}s 内无操作将默认同意。`}
      onClose={() => respond(PLAN_HITL_DENY)}
      footer={
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-gray-500">倒计时 {secs}s</span>
          <div className="flex gap-2">
            <button
              type="button"
              className="rounded-lg border border-gray-200 bg-white px-4 py-2 text-sm text-gray-700 hover:bg-gray-50"
              onClick={() => respond(PLAN_HITL_DENY)}
            >
              拒绝
            </button>
            <button
              type="button"
              className="rounded-lg bg-sky-600 px-4 py-2 text-sm font-medium text-white hover:bg-sky-700"
              onClick={() => respond(PLAN_HITL_APPROVE)}
            >
              同意
            </button>
          </div>
        </div>
      }
    >
      <div className="space-y-2 text-sm text-gray-800">
        <p>{pending.prompt}</p>
        {title ? (
          <p>
            标题：<span className="font-medium">{title}</span>
          </p>
        ) : null}
        {pending.plan?.planId ? (
          <p className="font-mono text-xs text-gray-500">planId: {pending.plan.planId}</p>
        ) : null}
      </div>
    </Modal>
  )
}
