// agent/approval.ts — map a shell blacklist marker into a HITL request.
// Strategy borrowed from agent-service's tool-approval-hitl, reduced to the shell gate.
import type { CallToolResult, ToolContext } from './types.js'
import {
  isShellApprovalRequiredPayload,
  type ShellApprovalRequiredPayload,
} from './shell-policy.js'
import { platformName, resolveShellTarget, shellHint } from './shell-target.js'

export const TOOL_APPROVAL_REQUIRED = '__waw_tool_approval_required__' as const

export interface ToolApprovalRequiredPayload {
  [TOOL_APPROVAL_REQUIRED]: true
  tool: string
  matchedRule: string
}

export function isToolApprovalRequiredPayload(
  value: unknown,
): value is ToolApprovalRequiredPayload {
  if (!value || typeof value !== 'object') return false
  const o = value as Record<string, unknown>
  return (
    o[TOOL_APPROVAL_REQUIRED] === true &&
    typeof o.tool === 'string' &&
    typeof o.matchedRule === 'string'
  )
}

export interface ToolApprovalRequest {
  hitl: {
    id: string
    callId: string
    kind: 'shell_approval' | 'tool_approval'
    prompt: string
    shell?: { command: string; matchedRule: string }
  }
  retryCtx: Pick<ToolContext, 'bypassShellBlacklist' | 'bypassToolBlacklist'>
  denyText: string
}

function shellGate(callId: string, approval: ShellApprovalRequiredPayload): ToolApprovalRequest {
  // The shell the command will ACTUALLY run under, so the prompt names the thing the
  // user is approving. It said "Linux bash" on Linux while the command went to `/bin/sh`.
  const target = resolveShellTarget()
  const shellEnv = `${platformName()} ${shellHint(target)}`
  // English: interface copy is English throughout (`docs/tui.md`), and this is
  // the one prompt where a misread answer runs a destructive command.
  const prompt =
    `Shell command matched the blacklist rule "${approval.matchedRule}" (${shellEnv}). ` +
    `Run it anyway?\n\n${approval.command}`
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

function toolGate(callId: string, approval: ToolApprovalRequiredPayload): ToolApprovalRequest {
  return {
    hitl: {
      id: callId,
      callId,
      kind: 'tool_approval',
      prompt: `Tool "${approval.tool}" matched the blacklist rule "${approval.matchedRule}". Run it anyway?`,
    },
    retryCtx: { bypassToolBlacklist: true },
    denyText: `user denied tool (blacklist: ${approval.matchedRule}): ${approval.tool}`,
  }
}

/** Detect a blacklist marker in a tool result and build the HITL request. */
export function detectToolApproval(callId: string, payload: unknown): ToolApprovalRequest | null {
  if (isShellApprovalRequiredPayload(payload)) return shellGate(callId, payload)
  if (isToolApprovalRequiredPayload(payload)) return toolGate(callId, payload)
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
