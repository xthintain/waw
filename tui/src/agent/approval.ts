// agent/approval.ts — map a shell blacklist marker into a HITL request.
// Strategy borrowed from agent-service's tool-approval-hitl, reduced to the shell gate.
import type { CallToolResult, ToolContext } from './types.js'
import {
  isShellApprovalRequiredPayload,
  type ShellApprovalRequiredPayload,
} from './shell-policy.js'
import { platformName, resolveShellTarget, shellHint } from './shell-target.js'

export const TOOL_APPROVAL_REQUIRED = '__waw_tool_approval_required__' as const

/**
 * A tool asking for an explicit user decision before it runs.
 *
 * Distinct from the blacklist marker above: that one means "you configured a
 * rule against this and may override it", while this one means the operation is
 * irreversible enough that it never runs without a human saying yes. The
 * runner therefore refuses it when no confirmation channel exists instead of
 * re-issuing the call (see `confirmOnly`).
 */
export const TOOL_CONFIRM_REQUIRED = '__waw_tool_confirm_required__' as const

export interface ToolApprovalRequiredPayload {
  [TOOL_APPROVAL_REQUIRED]: true
  tool: string
  matchedRule: string
}

export interface ToolConfirmRequiredPayload {
  [TOOL_CONFIRM_REQUIRED]: true
  tool: string
  prompt: string
}

/** The tool result a handler returns when it wants the user's explicit yes. */
export function toolConfirmRequiredResult(tool: string, prompt: string): CallToolResult {
  const payload: ToolConfirmRequiredPayload = {
    [TOOL_CONFIRM_REQUIRED]: true,
    tool,
    prompt,
  }
  return { content: [{ type: 'text', text: JSON.stringify(payload) }] }
}

export function isToolConfirmRequiredPayload(value: unknown): value is ToolConfirmRequiredPayload {
  if (!value || typeof value !== 'object') return false
  const o = value as Record<string, unknown>
  return (
    o[TOOL_CONFIRM_REQUIRED] === true && typeof o.tool === 'string' && typeof o.prompt === 'string'
  )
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
  retryCtx: Pick<ToolContext, 'bypassShellBlacklist' | 'bypassToolBlacklist' | 'confirmApproved'>
  denyText: string
  /**
   * A confirmation the run must not skip.
   *
   * With the HITL module off (or an auto-approved run) the ordinary approval
   * path re-issues the call without asking, which is right for a blacklist the
   * user configured. It is wrong for an operation whose whole contract is "a
   * human said yes": the runner denies those when no one can be asked.
   */
  confirmOnly?: boolean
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

function confirmGate(callId: string, payload: ToolConfirmRequiredPayload): ToolApprovalRequest {
  return {
    hitl: {
      id: callId,
      callId,
      kind: 'tool_approval',
      prompt: payload.prompt,
    },
    // The explicit yes — not a blacklist override — is what the tool checks.
    retryCtx: { confirmApproved: true },
    denyText: `user declined "${payload.tool}" at the confirmation prompt`,
    confirmOnly: true,
  }
}

/** Detect an approval marker in a tool result and build the HITL request. */
export function detectToolApproval(callId: string, payload: unknown): ToolApprovalRequest | null {
  if (isShellApprovalRequiredPayload(payload)) return shellGate(callId, payload)
  if (isToolApprovalRequiredPayload(payload)) return toolGate(callId, payload)
  if (isToolConfirmRequiredPayload(payload)) return confirmGate(callId, payload)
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
