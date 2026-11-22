import { describe, expect, it } from 'vitest'
import {
  TOOL_APPROVAL_REQUIRED,
  TOOL_CONFIRM_REQUIRED,
  detectToolApproval,
  deniedApprovalResult,
  isToolConfirmRequiredPayload,
  parseHtlAnswer,
  toolConfirmRequiredResult,
} from './approval.js'
import { SHELL_APPROVAL_REQUIRED } from './shell-policy.js'

describe('detectToolApproval', () => {
  it('builds a ToolApprovalRequest from a shell marker', () => {
    const payload = {
      [SHELL_APPROVAL_REQUIRED]: true,
      command: 'rm -rf src',
      matchedRule: 'rm -rf *',
      reason: 'r',
    }
    const req = detectToolApproval('call-1', JSON.parse(JSON.stringify(payload)))
    expect(req).not.toBeNull()
    expect(req!.hitl.kind).toBe('shell_approval')
    expect(req!.hitl.shell!.command).toBe('rm -rf src')
    expect(req!.retryCtx.bypassShellBlacklist).toBe(true)
    expect(req!.denyText).toContain('rm -rf src')
  })

  it('builds a request from a tool-name marker', () => {
    const req = detectToolApproval('call-2', {
      [TOOL_APPROVAL_REQUIRED]: true,
      tool: 'shell::exec',
      matchedRule: 'shell::*',
    })
    expect(req!.hitl.kind).toBe('tool_approval')
    expect(req!.retryCtx.bypassToolBlacklist).toBe(true)
    expect(req!.denyText).toContain('shell::exec')
  })

  it('builds a confirm-only request that carries its own prompt', () => {
    const result = toolConfirmRequiredResult('host::restart', 'Restart the host?')
    const payload = JSON.parse((result.content[0] as { text: string }).text) as unknown
    expect(isToolConfirmRequiredPayload(payload)).toBe(true)

    const req = detectToolApproval('call-3', payload)
    expect(req).not.toBeNull()
    expect(req!.confirmOnly).toBe(true)
    expect(req!.hitl.kind).toBe('tool_approval')
    expect(req!.hitl.prompt).toBe('Restart the host?')
    // The explicit yes, never the blacklist override: an approved blacklist
    // entry must not satisfy a tool whose contract is "a human said yes".
    expect(req!.retryCtx).toEqual({ confirmApproved: true })
    expect(req!.denyText).toContain('host::restart')
  })

  it('marks the confirm payload with its own key', () => {
    const payload = JSON.parse(
      (toolConfirmRequiredResult('host::restart', 'yes?').content[0] as { text: string }).text,
    ) as Record<string, unknown>
    expect(payload[TOOL_CONFIRM_REQUIRED]).toBe(true)
    expect(payload[TOOL_APPROVAL_REQUIRED]).toBeUndefined()
  })

  it('returns null for a non-marker result', () => {
    expect(detectToolApproval('c', { contentType: 'json' })).toBeNull()
    expect(detectToolApproval('c', 'plain')).toBeNull()
  })
})

describe('deniedApprovalResult', () => {
  it('marks the result as an error with the deny message', () => {
    const r = deniedApprovalResult('denied')
    expect(r.isError).toBe(true)
    expect(r.content[0]).toEqual({ type: 'text', text: 'denied' })
  })
})

describe('parseHtlAnswer', () => {
  it('accepts y/yes/approve and denies anything else', () => {
    expect(parseHtlAnswer('y')).toBe(true)
    expect(parseHtlAnswer('YES')).toBe(true)
    expect(parseHtlAnswer('approve')).toBe(true)
    expect(parseHtlAnswer('n')).toBe(false)
    expect(parseHtlAnswer('no')).toBe(false)
    expect(parseHtlAnswer('')).toBe(false)
  })
})
