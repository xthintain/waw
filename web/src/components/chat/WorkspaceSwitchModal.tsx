import { Modal } from '../models/ModelHubUi'
import { WORKSPACE_HITL_APPROVE, WORKSPACE_HITL_DENY, type PendingHitl } from '@waw/shared-types'

function titleForMode(mode: string | undefined): string {
  if (mode === 'move_session') return '迁移会话到另一工作区'
  if (mode === 'set_primary') return '更换工作区 primary 根目录'
  return '切换工作区根目录'
}

function subtitleForMode(mode: string | undefined): string {
  if (mode === 'move_session') {
    return '确认后当前会话将归属目标工作区；后续 shell / 文件工具使用该工作区的 primary 与 roots。拒绝则本次调用失败并回传给模型。'
  }
  if (mode === 'set_primary') {
    return '确认后将更新当前会话所属 Project 的 primaryRoot（影响默认 cwd / Git / AGENTS.md / Plan）。不会改全局默认根。拒绝则本次调用失败并回传给模型。'
  }
  return '此操作会永久修改全局工作区根目录，影响后续 shell_exec、Git 等信息。拒绝则本次调用失败并回传给模型。'
}

function fromLabel(mode: string | undefined): string {
  if (mode === 'move_session') return '当前工作区'
  if (mode === 'set_primary') return '当前 primary'
  return '当前根目录'
}

function toLabel(mode: string | undefined): string {
  if (mode === 'move_session') return '目标工作区'
  if (mode === 'set_primary') return '新 primary'
  return '切换为'
}

export function WorkspaceSwitchModal({
  pending,
  onRespond,
}: {
  pending: PendingHitl
  onRespond: (response: string) => void
}) {
  const mode = pending.workspace?.mode ?? 'set_global'
  const from = pending.workspace?.from ?? '（未知）'
  const to = pending.workspace?.to ?? pending.prompt
  const reason = pending.workspace?.reason

  return (
    <Modal
      title={titleForMode(mode)}
      subtitle={subtitleForMode(mode)}
      onClose={() => onRespond(WORKSPACE_HITL_DENY)}
      footer={
        <div className="flex justify-end gap-2">
          <button
            type="button"
            className="rounded-lg border border-gray-200 bg-white px-4 py-2 text-sm text-gray-700 hover:bg-gray-50"
            onClick={() => onRespond(WORKSPACE_HITL_DENY)}
          >
            拒绝
          </button>
          <button
            type="button"
            className="rounded-lg bg-amber-600 px-4 py-2 text-sm font-medium text-white hover:bg-amber-700"
            onClick={() => onRespond(WORKSPACE_HITL_APPROVE)}
          >
            确认切换
          </button>
        </div>
      }
    >
      <div className="space-y-3 text-sm">
        {reason ? (
          <p className="text-gray-600">
            原因：
            <span className="ml-1 text-gray-900">{reason}</span>
          </p>
        ) : null}
        <div>
          <p className="mb-1 font-medium text-gray-800">{fromLabel(mode)}</p>
          <pre className="max-h-24 overflow-auto rounded-lg border border-gray-200 bg-gray-50 p-3 font-mono text-xs whitespace-pre-wrap break-all text-gray-900">
            {from}
          </pre>
        </div>
        <div>
          <p className="mb-1 font-medium text-gray-800">{toLabel(mode)}</p>
          <pre className="max-h-24 overflow-auto rounded-lg border border-amber-200 bg-amber-50 p-3 font-mono text-xs whitespace-pre-wrap break-all text-amber-950">
            {to}
          </pre>
        </div>
      </div>
    </Modal>
  )
}
