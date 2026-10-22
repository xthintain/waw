import { describe, expect, it } from 'vitest'
import {
  evaluateShellPolicy,
  matchShellGlob,
  isShellApprovalRequiredPayload,
  defaultBlacklistFor,
  POSIX_BLACKLIST,
  DEFAULT_BLACKLIST,
  SHELL_APPROVAL_REQUIRED,
} from './shell-policy.js'

describe('matchShellGlob', () => {
  it('matches whole-line glob, case-insensitively for pwsh', () => {
    expect(matchShellGlob('del /s /q *', 'Del /S /Q C:\\temp', 'pwsh')).toBe(true)
    expect(
      matchShellGlob('Remove-Item -Recurse*', 'Remove-Item -Recurse -Force C:\\', 'pwsh'),
    ).toBe(true)
    expect(matchShellGlob('ls *', 'ls -la', 'posix')).toBe(true)
    expect(matchShellGlob('ls', 'pwd', 'posix')).toBe(false)
  })

  it('matches case-SENSITIVELY for POSIX, the way the shell does', () => {
    // `RM` is a different word from `rm` to a POSIX shell, so folding case here would
    // only produce blocks the shell itself would have rejected anyway.
    expect(matchShellGlob('rm -rf *', 'rm -rf /tmp', 'posix')).toBe(true)
    expect(matchShellGlob('rm -rf *', 'RM -RF /tmp', 'posix')).toBe(false)
    expect(matchShellGlob('sudo *', 'SUDO rm -rf /', 'posix')).toBe(false)
  })
})

describe('the blacklist is per shell family', () => {
  it('does not ship Windows rules to a POSIX shell', () => {
    const posix = defaultBlacklistFor('posix')
    expect(posix).toContain('sudo *')
    expect(posix).toContain('rm -rf *')
    expect(posix).toContain('mkfs*')
    // `del`/`diskpart` are ordinary words here, and a rule that can never match makes
    // the list look longer than it is.
    expect(posix).not.toContain('del /s /q *')
    expect(posix).not.toContain('diskpart*')
  })

  it('keeps the POSIX rules in the Windows list too', () => {
    // `/bin/sh` is present on plenty of Windows dev boxes (Git Bash), and `rm -rf *`
    // typed there is exactly as destructive.
    expect(defaultBlacklistFor('pwsh')).toContain('rm -rf *')
    expect(defaultBlacklistFor('pwsh')).toContain('del /s /q *')
    expect(DEFAULT_BLACKLIST.length).toBeGreaterThan(POSIX_BLACKLIST.length)
  })

  it('blocks the destructive POSIX commands it names', () => {
    const policy = { whitelist: [], blacklist: defaultBlacklistFor('posix') }
    for (const cmd of ['sudo rm -rf /', 'mkfs.ext4 /dev/sda1', 'dd if=/dev/zero of=/dev/sda']) {
      const d = evaluateShellPolicy(cmd, policy, { flavor: 'posix' })
      expect(d.ok, `${cmd} must be blocked`).toBe(false)
    }
    expect(evaluateShellPolicy('ls -la', policy, { flavor: 'posix' }).ok).toBe(true)
  })
})

describe('evaluateShellPolicy', () => {
  const policy = { whitelist: ['ls *', 'Get-ChildItem *'], blacklist: ['del /s /q *'] }
  it('blocks on blacklist', () => {
    const d = evaluateShellPolicy('del /s /q C:\\tmp', policy, { flavor: 'pwsh' })
    if (d.ok) throw new Error('expected blocked')
    expect(d.kind).toBe('blacklist')
  })
  it('bypasses the blacklist when approved (still whitelist-gated)', () => {
    const d = evaluateShellPolicy('del /s /q C:\\tmp', policy, {
      bypassBlacklist: true,
      flavor: 'pwsh',
    })
    expect(d.ok).toBe(false)
  })
  it('allows whitelisted commands', () => {
    expect(evaluateShellPolicy('ls -la', policy, { flavor: 'posix' }).ok).toBe(true)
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
