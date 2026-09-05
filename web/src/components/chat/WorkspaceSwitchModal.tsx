import { Modal } from '../models/ModelHubUi'
import { WORKSPACE_HITL_APPROVE, WORKSPACE_HITL_DENY, type PendingHitl } from '@waw/shared-types'

function titleForMode(mode: string | undefined): string {
  if (mode === 'move_workspace') return '切换根目录并迁移会话'
  if (mode === 'move_session') return '迁移会话到另一工作区'
  return '切换工作区根目录'
}

function subtitleForMode(mode: string | undefined): string {
  if (mode === 'move_workspace') {
    return '确认后：若目标根目录已有工作区则把当前会话迁入，否则用指定名称（缺省取路径名）新建工作区并迁入；后续 shell / 文件工具使用该工作区的 primary 与 roots。对话记录不复制，仅改归属。拒绝则本次调用失败并回传给模型。'
  }
  if (mode === 'move_session') {
    return '确认后当前会话将归属目标工作区；后续 shell / 文件工具使用该工作区的 primary 与 roots。拒绝则本次调用失败并回传给模型。'
  }
  return '此操作会永久修改全局工作区根目录，影响后续 shell_exec、Git 等信息。拒绝则本次调用失败并回传给模型。'
}

function fromLabel(mode: string | undefined): string {
  if (mode === 'move_workspace') return '当前工作区'
  if (mode === 'move_session') return '当前工作区'
  return '当前根目录'
}

function toLabel(mode: string | undefined): string {
  if (mode === 'move_workspace') return '目标根目录'
  if (mode === 'move_session') return '目标工作区'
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
  const targetWorkspaceName = pending.workspace?.targetWorkspaceName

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
        {mode === 'move_workspace' && targetWorkspaceName ? (
          <p className="text-gray-600">
            新工作区名称：
            <span className="ml-1 font-medium text-gray-900">{targetWorkspaceName}</span>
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
