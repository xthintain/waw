// 复制自 agent-service@8cce5c34 agents/tool-approval-hitl.ts（fork）。
// 剪除：workspace::switch / cmd::plan::create gate 及其 policy imports（TUI v1 无多工作区/Plan）。
// 工具「先返回审批标记 → HITL 弹窗 → 带 flag 重试」的检测表。
// 新增同类审批工具时只在此表追加，勿在 AgentRunner 再堆 if。
import type { CallToolResult, PendingHitl } from '@waw/shared-types'
import {
  isShellApprovalRequiredPayload,
  type ShellApprovalRequiredPayload,
} from './tools/shell-policy.js'
import type { ToolContext } from './tools/registry.js'
import { layerLogger } from '../logging/index.js'

const log = layerLogger('tool-approval-hitl', 'run', 'basic')

export interface ToolApprovalRequest {
  hitl: PendingHitl
  retryCtx: Partial<ToolContext>
  denyText: string
}

type Gate = {
  tool: string
  match: (payload: unknown) => boolean
  build: (callId: string, payload: unknown) => ToolApprovalRequest
}

function shellGate(callId: string, approval: ShellApprovalRequiredPayload): ToolApprovalRequest {
  const shellEnv = process.platform === 'win32' ? 'Windows pwsh 7+' : 'Linux bash'
  const prompt = `Shell 命令命中黑名单「${approval.matchedRule}」（执行环境：${shellEnv}），是否允许越权执行？\n\n${approval.command}`
  return {
    hitl: {
      callId,
      prompt,
      kind: 'shell_approval',
      shell: { command: approval.command, matchedRule: approval.matchedRule },
    },
    retryCtx: { bypassShellBlacklist: true },
    denyText: `user denied shell command (blacklist: ${approval.matchedRule}): ${approval.command}`,
  }
}

const GATES: Gate[] = [
  {
    tool: 'shell::exec',
    match: isShellApprovalRequiredPayload,
    build: (callId, payload) => shellGate(callId, payload as ShellApprovalRequiredPayload),
  },
]

export function detectToolApproval(
  tool: string,
  callId: string,
  payload: unknown,
): ToolApprovalRequest | null {
  const gate = GATES.find((g) => g.tool === tool && g.match(payload))
  if (gate) {
    log.info({ tool, callId, event: 'approval.detected' }, 'tool approval gate matched')
  }
  return gate ? gate.build(callId, payload) : null
}

export function deniedApprovalResult(denyText: string): CallToolResult {
  return {
    content: [{ type: 'text', text: denyText }],
    isError: true,
  }
}
