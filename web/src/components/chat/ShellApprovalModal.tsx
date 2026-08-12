import { Modal } from '../models/ModelHubUi'
import { SHELL_HITL_APPROVE, SHELL_HITL_DENY, type PendingHitl } from '@waw/shared-types'

export function ShellApprovalModal({
  pending,
  onRespond,
}: {
  pending: PendingHitl
  onRespond: (response: string) => void
}) {
  const command = pending.shell?.command ?? pending.prompt
  const rule = pending.shell?.matchedRule

  return (
    <Modal
      title="Shell 越权请求"
      subtitle="命令命中黑名单，需你确认后才会执行。拒绝则本次调用失败并回传给模型。"
      onClose={() => onRespond(SHELL_HITL_DENY)}
      footer={
        <div className="flex justify-end gap-2">
          <button
            type="button"
            className="rounded-lg border border-gray-200 bg-white px-4 py-2 text-sm text-gray-700 hover:bg-gray-50"
            onClick={() => onRespond(SHELL_HITL_DENY)}
          >
            拒绝
          </button>
          <button
            type="button"
            className="rounded-lg bg-amber-600 px-4 py-2 text-sm font-medium text-white hover:bg-amber-700"
            onClick={() => onRespond(SHELL_HITL_APPROVE)}
          >
            允许执行
          </button>
        </div>
      }
    >
      <div className="space-y-3 text-sm">
        {rule ? (
          <p className="text-gray-600">
            命中规则：
            <code className="rounded bg-amber-50 px-1.5 py-0.5 font-mono text-amber-900">
              {rule}
            </code>
          </p>
        ) : null}
        <div>
          <p className="mb-1 font-medium text-gray-800">待执行命令</p>
          <pre className="max-h-48 overflow-auto rounded-lg border border-gray-200 bg-gray-50 p-3 font-mono text-xs whitespace-pre-wrap break-all text-gray-900">
            {command}
          </pre>
        </div>
      </div>
    </Modal>
  )
}
