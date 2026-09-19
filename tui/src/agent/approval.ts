// agent/approval.ts — map a shell blacklist marker into a HITL request.
// Strategy borrowed from agent-service's tool-approval-hitl, reduced to the shell gate.
import type { CallToolResult, ToolContext } from './types.js'
import {
  isShellApprovalRequiredPayload,
  type ShellApprovalRequiredPayload,
} from './shell-policy.js'

export interface ToolApprovalRequest {
  hitl: {
    id: string
    callId: string
    kind: 'shell_approval'
    prompt: string
    shell: { command: string; matchedRule: string }
  }
  retryCtx: Pick<ToolContext, 'bypassShellBlacklist'>
  denyText: string
}

function shellGate(callId: string, approval: ShellApprovalRequiredPayload): ToolApprovalRequest {
  const shellEnv = process.platform === 'win32' ? 'Windows pwsh 7+' : 'Linux bash'
  const prompt = `Shell 命令命中黑名单「${approval.matchedRule}」（执行环境：${shellEnv}），是否允许越权执行？\n\n${approval.command}`
  return {
    hitl: {
      id: callId,
      callId,
      kind: 'shell_approval',
      prompt,
      shell: { command: approval.command, matchedRule: approval.matchedRule },
    },
    retryCtx: { bypassShellBlacklist: true },
    denyText: `user denied shell command (blacklist: ${approval.matchedRule}): ${approval.command}`,
  }
}

/** Detect a shell_approval marker in a tool result and build the HITL request. */
export function detectToolApproval(callId: string, payload: unknown): ToolApprovalRequest | null {
  if (isShellApprovalRequiredPayload(payload)) return shellGate(callId, payload)
  return null
}

export function deniedApprovalResult(denyText: string): CallToolResult {
  return { content: [{ type: 'text', text: denyText }], isError: true }
}

/** true = the user approved. Accepts y/yes/approve (case-insensitive). */
export function parseHtlAnswer(answer: string): boolean {
  const a = answer.trim().toLowerCase()
  return a === 'y' || a === 'yes' || a === 'approve'
}
