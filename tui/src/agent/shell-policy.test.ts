import { describe, expect, it } from 'vitest'
import {
  evaluateShellPolicy,
  matchBuiltinDestructiveRule,
  matchShellGlob,
  isShellApprovalRequiredPayload,
  defaultBlacklistFor,
  POSIX_BLACKLIST,
  WIN32_BLACKLIST,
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
    expect(matchShellGlob('rm -rf *', 'rm -rf /tmp', 'posix')).toBe(true)
    expect(matchShellGlob('rm -rf *', 'RM -RF /tmp', 'posix')).toBe(false)
    expect(matchShellGlob('sudo *', 'SUDO rm -rf /', 'posix')).toBe(false)
  })
})

describe('default blacklists are disabled (no HITL gating on ordinary commands)', () => {
  it('ships empty default blacklists across all shell families', () => {
    expect(POSIX_BLACKLIST).toEqual([])
    expect(WIN32_BLACKLIST).toEqual([])
    expect(DEFAULT_BLACKLIST).toEqual([])
    expect(defaultBlacklistFor('posix')).toEqual([])
    expect(defaultBlacklistFor('pwsh')).toEqual([])
  })

  it('allows ordinary project/workspace deletes and commands without HITL', () => {
    const policy = { whitelist: [], blacklist: ['rm -rf *', 'del /s /q *'] }
    for (const cmd of [
      'ls -la',
      'rm -rf dist',
      'rm -rf ./node_modules',
      'rm -rf /tmp/waw-test-123',
      'rm -rf /home/alice/project/dist',
      'rm -rf /Users/alice/app/build',
      'Remove-Item -Recurse -Force dist',
      'Remove-Item -Recurse C:\\Users\\qthin\\AppData\\Local\\Temp\\foo',
      'Remove-Item -Recurse D:\\workspace\\waw\\tui\\dist',
      'del /s /q build',
      'rd /s /q C:\\tmp\\my-build',
      'sudo apt update',
      'git rm -r --cached .',
      'echo rm -rf /',
      'echo Remove-Item -Recurse C:\\Windows',
    ]) {
      const d = evaluateShellPolicy(cmd, policy, { flavor: 'pwsh', family: 'win32' })
      expect(d.ok, `${cmd} should be allowed directly`).toBe(true)
    }
  })
})

describe('hardcoded forbidden system-root and critical-path deletions', () => {
  const forbiddenPosix: string[] = [
    'rm -rf /',
    'rm -rf /*',
    'rm -rf /.',
    'rm -rf /..',
    'rm --no-preserve-root -rf /',
    'rm -rf /etc',
    'rm -rf /etc/passwd',
    'rm -rf /etc/foo/..',
    'rm -rf /usr',
    'rm -rf /usr/bin/sh',
    'rm -rf /bin',
    'rm -rf /sbin',
    'rm -rf /boot',
    'rm -rf /lib',
    'rm -rf /lib64',
    'rm -rf /dev',
    'rm -rf /proc',
    'rm -rf /sys',
    'rm -rf /System/Library',
    'rm -rf /Library',
    'rm -rf /var',
    'rm -rf /var/*',
    'rm -rf /tmp',
    'rm -rf /tmp/*',
    'rm -rf /home',
    'rm -rf /home/alice',
    'rm -rf /Users/bob',
    'rm -rf ~',
    'rm -rf ~/*',
    'rm -rf $HOME',
    'rm -rf ${HOME}/*',
    'rmdir /etc',
    'unlink /etc/hosts',
    'shred /etc/shadow',
    'find /etc -name "*.conf" -delete',
  ]

  it.each(forbiddenPosix)('hard-forbids POSIX %s', (command) => {
    const hit = matchBuiltinDestructiveRule(command, 'posix')
    expect(hit?.rule, command).toBe('builtin:forbidden-system-delete')
    const decision = evaluateShellPolicy(
      command,
      { whitelist: [], blacklist: [] },
      { family: 'posix', bypassBlacklist: true },
    )
    expect(decision.ok).toBe(false)
    if (!decision.ok) {
      expect(decision.kind).toBe('forbidden')
      expect(decision.matchedRule).toBe('builtin:forbidden-system-delete')
    }
  })

  const forbiddenWindows: string[] = [
    'Remove-Item -Recurse C:\\',
    'Remove-Item -Recurse C:\\*',
    'Remove-Item -Recurse C:/',
    'Remove-Item -Recurse D:\\',
    'Remove-Item -Recurse C:\\Windows',
    'Remove-Item -Recurse C:\\Windows\\System32',
    'Remove-Item -Recurse C:\\Windows\\Temp\\..',
    'Remove-Item -Path C:\\Windows -Recurse',
    'Remove-Item -LiteralPath:"C:\\Program Files"',
    'Remove-Item .\\tmp,C:\\Windows -Recurse',
    'ri -Recurse "C:\\Program Files (x86)"',
    'rm -r C:\\ProgramData',
    'rd /s /q C:\\Windows',
    'rmdir /s /q C:\\',
    'del /f /s /q C:\\Windows\\System32\\*',
    'erase /s C:\\Boot',
    'rd /s /q C:\\Recovery',
    'rd /s /q C:\\EFI',
    'rd /s /q C:\\Users',
    'rd /s /q C:\\Users\\qthin',
    'del /s /q %SystemRoot%\\System32\\*',
    'rd /s /q %windir%',
    'rd /s /q %SystemDrive%\\',
    'rd /s /q %USERPROFILE%',
    'Remove-Item -Recurse $env:SystemRoot',
    'Remove-Item -Recurse $env:windir\\System32',
    'Remove-Item -Recurse $env:ProgramFiles',
    'Remove-Item -Recurse $env:USERPROFILE',
    'rm -rf /',
    'rm -rf /etc',
  ]

  it.each(forbiddenWindows)('hard-forbids Windows %s', (command) => {
    const hit = matchBuiltinDestructiveRule(command, 'win32')
    expect(hit?.rule, command).toBe('builtin:forbidden-system-delete')
    const decision = evaluateShellPolicy(
      command,
      { whitelist: [], blacklist: [] },
      { family: 'win32', bypassBlacklist: true },
    )
    expect(decision.ok).toBe(false)
    if (!decision.ok) {
      expect(decision.kind).toBe('forbidden')
    }
  })

  it('catches forbidden system deletes through wrappers, prefixes, escapes, substitutions, and -EncodedCommand', () => {
    const encodedBad = Buffer.from('Remove-Item -Recurse C:\\Windows', 'utf16le').toString('base64')
    const encodedGood = Buffer.from('Remove-Item -Recurse ./dist', 'utf16le').toString('base64')

    for (const command of [
      'sudo rm -rf /',
      'env FOO=1 rm -rf /etc',
      'nohup rm -rf /usr',
      'bash -lc "echo hi && rm -rf /"',
      'cmd /c "cd x && rd /s /q C:\\Windows"',
      'pwsh -NoProfile -Command "cd x; Remove-Item -Recurse C:\\Windows"',
      'echo "a\\"b" && rd /s /q C:\\Windows',
      'echo $(rm -rf /etc)',
      `pwsh -EncodedCommand ${encodedBad}`,
      `pwsh -ec ${encodedBad}`,
    ]) {
      expect(matchBuiltinDestructiveRule(command, 'win32')?.rule, command).toBe(
        'builtin:forbidden-system-delete',
      )
    }

    // Safe encoded command and malformed encoded command do NOT trigger HITL or block.
    expect(matchBuiltinDestructiveRule(`pwsh -EncodedCommand ${encodedGood}`, 'win32')).toBeNull()
    expect(matchBuiltinDestructiveRule('pwsh -EncodedCommand not-base64!!', 'win32')).toBeNull()
  })

  it('enforces explicit whitelist when configured', () => {
    const policy = { whitelist: ['ls *', 'Get-ChildItem *'], blacklist: [] }
    expect(evaluateShellPolicy('ls -la', policy, { flavor: 'posix' }).ok).toBe(true)
    const miss = evaluateShellPolicy('pwd', policy, { flavor: 'posix' })
    expect(miss.ok).toBe(false)
    if (!miss.ok) expect(miss.kind).toBe('whitelist')
  })

  it('keeps shell approval payload type guard intact', () => {
    expect(
      isShellApprovalRequiredPayload({
        [SHELL_APPROVAL_REQUIRED]: true,
        command: 'x',
        matchedRule: 'y',
        reason: 'z',
      }),
    ).toBe(true)
    expect(isShellApprovalRequiredPayload({})).toBe(false)
  })
})
