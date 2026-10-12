// 切换工作区：工具先返回审批标记，AgentRunner 走 HITL 弹窗后再带 flag 真正写入。
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('workspace-switch-policy', 'sys', 'basic')

export const WORKSPACE_SWITCH_APPROVAL_REQUIRED =
  '__waw_workspace_switch_approval_required__' as const

/** move_workspace=按 path 查/建工作区并迁入（新建名可来自 workspaceName）；move_session=迁到指定工作区（回迁）；set_global=旧全局根（flag 关闭时） */
export type WorkspaceSwitchMode = 'move_workspace' | 'move_session' | 'set_global'

export interface WorkspaceSwitchApprovalRequiredPayload {
  [WORKSPACE_SWITCH_APPROVAL_REQUIRED]: true
  mode: WorkspaceSwitchMode
  from: string
  to: string
  reason?: string
  workspaceId?: string
  workspaceName?: string
  targetWorkspaceId?: string
  targetWorkspaceName?: string
}

export function isWorkspaceSwitchApprovalRequiredPayload(
  value: unknown,
): value is WorkspaceSwitchApprovalRequiredPayload {
  if (!value || typeof value !== 'object') return false
  const o = value as Record<string, unknown>
  const mode = o.mode
  const modeOk =
    mode === undefined ||
    mode === 'move_workspace' ||
    mode === 'move_session' ||
    mode === 'set_global'
  const result =
    o[WORKSPACE_SWITCH_APPROVAL_REQUIRED] === true &&
    modeOk &&
    typeof o.from === 'string' &&
    typeof o.to === 'string' &&
    o.from.trim().length > 0 &&
    o.to.trim().length > 0
  if (result) {
    log.debug(
      { mode: o.mode, event: 'workspace_switch.approval_required' },
      'workspace switch approval required',
    )
  }
  return result
}
