import { describe, expect, it } from 'vitest'
import {
  evaluateShellPolicy,
  matchShellGlob,
  isShellApprovalRequiredPayload,
  SHELL_APPROVAL_REQUIRED,
} from './shell-policy.js'

describe('matchShellGlob', () => {
  it('matches case-insensitive whole-line glob', () => {
    expect(matchShellGlob('del /s /q *', 'Del /S /Q C:\\temp')).toBe(true)
    expect(matchShellGlob('Remove-Item -Recurse*', 'Remove-Item -Recurse -Force C:\\')).toBe(true)
    expect(matchShellGlob('ls *', 'ls -la')).toBe(true)
    expect(matchShellGlob('ls', 'pwd')).toBe(false)
  })
})

describe('evaluateShellPolicy', () => {
  const policy = { whitelist: ['ls *', 'Get-ChildItem *'], blacklist: ['del /s /q *'] }
  it('blocks on blacklist', () => {
    const d = evaluateShellPolicy('del /s /q C:\\tmp', policy)
    if (d.ok) throw new Error('expected blocked')
    expect(d.kind).toBe('blacklist')
  })
  it('bypasses the blacklist when approved (still whitelist-gated)', () => {
    const d = evaluateShellPolicy('del /s /q C:\\tmp', policy, { bypassBlacklist: true })
    expect(d.ok).toBe(false)
  })
  it('allows whitelisted commands', () => {
    expect(evaluateShellPolicy('ls -la', policy).ok).toBe(true)
  })
})

describe('isShellApprovalRequiredPayload', () => {
  it('recognises the marker payload', () => {
    const p = {
      [SHELL_APPROVAL_REQUIRED]: true,
      command: 'del /s /q x',
      matchedRule: 'del /s /q *',
      reason: 'r',
    }
    expect(isShellApprovalRequiredPayload(p)).toBe(true)
    expect(isShellApprovalRequiredPayload({ command: 'x' })).toBe(false)
  })
})
