// 黑名单 / 内置破坏性规则命中时交给 AgentRunner 的「需要审批」标记。
import type { CallToolResult } from '@waw/shared-types'
import {
  SHELL_APPROVAL_REQUIRED,
  type ShellApprovalRequiredPayload,
} from '../../settings/shell-policy'

/**
 * 审批标记结果（isError=false）。
 *
 * AgentRunner 解析这个 payload 后弹 HITL，批准时把 bypassShellBlacklist 放进重试上下文。
 * 凡是过 evaluateShellCommand 的工具（shell::exec、sandbox::e2b、shell::register 注册的
 * 动态工具）都必须原样返回它，而不是把命中写成普通错误——后者让用户没有越权入口，
 * 一条本来能跑的命令就变成永久失败。
 */
export function shellApprovalRequiredResult(
  command: string,
  matchedRule: string,
  reason: string,
): CallToolResult {
  const payload: ShellApprovalRequiredPayload = {
    [SHELL_APPROVAL_REQUIRED]: true,
    command,
    matchedRule,
    reason,
  }
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    isError: false,
  }
}
