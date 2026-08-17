import type { SessionPlan } from '@waw/shared-types'
import { Modal } from '../models/ModelHubUi'

/** 有活跃 Plan 时，发送普通消息前确认 TODO 状态（仅 plan 已创建时出现） */
export function PlanSendConfirmModal({
  plan,
  onContinue,
  onClearAndContinue,
  onCancel,
}: {
  plan: SessionPlan
  onContinue: () => void
  onClearAndContinue: () => void
  onCancel: () => void
}) {
  const must = [...plan.todos].filter((t) => t.mustComplete).sort((a, b) => a.order - b.order)
  const current =
    must.find((t) => t.status === 'in_progress') ?? must.find((t) => t.status === 'pending')
  const done = must.filter((t) => t.status === 'completed' || t.status === 'skipped').length

  return (
    <Modal
      title="确认 Plan TODO 状态"
      subtitle="当前会话有活跃 Plan。发送前请确认 TODO 无误；若不需要继续 Plan，可清除后发送。"
      onClose={onCancel}
      footer={
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-700 hover:bg-gray-50"
            onClick={onCancel}
          >
            取消
          </button>
          <button
            type="button"
            className="rounded-lg border border-red-200 bg-white px-3 py-2 text-sm text-red-700 hover:bg-red-50"
            onClick={onClearAndContinue}
          >
            清除 Plan 并发送
          </button>
          <button
            type="button"
            className="rounded-lg bg-sky-600 px-3 py-2 text-sm font-medium text-white hover:bg-sky-700"
            onClick={onContinue}
          >
            状态正确，继续发送
          </button>
        </div>
      }
    >
      <div className="space-y-3 text-sm text-gray-800">
        <p>
          <span className="font-medium">{plan.title}</span>
          <span className="ml-2 text-gray-500">
            {plan.kind} · {done}/{must.length}
          </span>
        </p>
        {current ? (
          <p className="rounded-lg bg-sky-50 px-3 py-2 text-sky-900">
            当前项：{current.order}. {current.title}
          </p>
        ) : (
          <p className="text-gray-500">无进行中的 must-do（可能已全部完成）。</p>
        )}
        <ol className="max-h-40 list-decimal space-y-1 overflow-auto pl-5 text-gray-700">
          {must.map((t) => (
            <li key={t.id} className={t.status === 'in_progress' ? 'font-medium text-sky-800' : ''}>
              {t.title}
              <span className="ml-1 text-xs text-gray-400">({t.status})</span>
            </li>
          ))}
        </ol>
        <p className="text-xs text-gray-500">
          可先在上方 Plan 面板编辑/删除单项，再点继续；或用「清除 Plan」退出 Plan 模式。
        </p>
      </div>
    </Modal>
  )
}
