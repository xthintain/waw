import { describe, expect, it } from 'vitest'
import {
  evaluateShellPolicy,
  matchBuiltinDestructiveRule,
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

describe('builtin destructive rules — the spellings a whole-line glob cannot name', () => {
  // A glob can only spell one arrangement. The flag moves, is abbreviated, is an alias,
  // or the command arrives wrapped in cmd /c.
  const blockedWindows: Array<[string, string]> = [
    ['Remove-Item -Recurse C:\\tmp', 'builtin:recursive-remove'],
    ['remove-item C:\\tmp -recurse', 'builtin:recursive-remove'],
    ['Remove-Item -r C:\\tmp', 'builtin:recursive-remove'],
    ['Remove-Item -Recurse:$true C:\\tmp', 'builtin:recursive-remove'],
    ['ri -Recurse C:\\tmp', 'builtin:recursive-remove'],
    ['rd /s C:\\tmp', 'builtin:recursive-remove'],
    ['del /s C:\\tmp\\*', 'builtin:recursive-remove'],
    ['del /f /s /q C:\\tmp\\*', 'builtin:recursive-remove'],
    ['erase /s C:\\tmp', 'builtin:recursive-remove'],
    ['rmdir /s /q C:\\tmp', 'builtin:recursive-remove'],
    ['cmd /c del /s /q C:\\tmp\\*', 'builtin:recursive-remove'],
    ['cmd /k del /s /q C:\\tmp\\*', 'builtin:recursive-remove'],
    ['pwsh -NoProfile -Command "Remove-Item -Recurse C:\\tmp"', 'builtin:recursive-remove'],
    // The wrapped argument is a whole script: it has to be split again, or only the
    // first word (cd/echo) is judged and the tail slips through.
    ['pwsh -NoProfile -Command "cd x; Remove-Item -Recurse C:\\tmp"', 'builtin:recursive-remove'],
    ['cmd /c "cd x && del /s /q *"', 'builtin:recursive-remove'],
    ['cmd /c "echo O\'Brien && del /s /q *"', 'builtin:recursive-remove'],
    // cmd.exe does not quote with `'`: a lone apostrophe must not hide the `&&` after it.
    ["cd C:\\Users\\O'Brien && del /s /q *", 'builtin:recursive-remove'],
    // Combined short options (-lc / -ec) run a script exactly like a bare -c.
    ['bash -lc "rm -rf /tmp/x"', 'builtin:recursive-remove'],
    ['sh -ec "rm -rf /tmp/x"', 'builtin:recursive-remove'],
    ['bash -c "echo hi && rm -rf /tmp/x"', 'builtin:recursive-remove'],
    // A long option containing `c` must not hide the real -Command marker further along.
    [
      'pwsh -ConfigurationName Microsoft.Exchange -Command "Remove-Item -Recurse C:\\tmp"',
      'builtin:recursive-remove',
    ],
    ['cd build && del /s /q *', 'builtin:recursive-remove'],
    ['Format-Volume -DriveLetter D', 'builtin:disk-destructive'],
    ['Clear-Disk -Number 1 -RemoveData', 'builtin:disk-destructive'],
    ['takeown /f C:\\Windows\\System32 /r', 'builtin:takeown'],
  ]
  it.each(blockedWindows)('blocks %s', (command, rule) => {
    expect(matchBuiltinDestructiveRule(command, 'win32')?.rule).toBe(rule)
  })

  const allowedWindows = [
    'Remove-Item C:\\tmp\\a.txt',
    'Get-ChildItem -Recurse C:\\work',
    'git rm -r --cached .',
    'dir C:\\work',
    'echo del /s /q x',
    'npm run build',
    'cmd /c dir',
    'pwsh -NoProfile -Command "Get-ChildItem -Recurse C:\\work"',
    'bash -lc "echo hi"',
    'echo "it\'s fine" && dir',
  ]
  it.each(allowedWindows)('leaves %s alone', (command) => {
    expect(matchBuiltinDestructiveRule(command, 'win32')).toBeNull()
  })

  it('reads rm with POSIX spelling on every family (Git Bash on Windows)', () => {
    for (const command of [
      'rm --recursive build',
      'rm -f -r build',
      'rm -Rv build',
      'rm -r build',
    ]) {
      expect(matchBuiltinDestructiveRule(command, 'posix')?.rule, command).toBe(
        'builtin:recursive-remove',
      )
      expect(matchBuiltinDestructiveRule(command, 'win32')?.rule, command).toBe(
        'builtin:recursive-remove',
      )
    }
  })

  it('unwraps and re-splits a scripted wrapper in the POSIX family too', () => {
    for (const command of [
      'bash -c "echo hi && rm -rf /tmp/x"',
      "bash -lc 'rm -rf /tmp/x'",
      "sh -ec 'rm -rf /tmp/x'",
      "zsh -ic 'rm -rf /tmp/x'",
    ]) {
      expect(matchBuiltinDestructiveRule(command, 'posix')?.rule, command).toBe(
        'builtin:recursive-remove',
      )
    }
    expect(matchBuiltinDestructiveRule('bash -lc "git status"', 'posix')).toBeNull()
    // A long option is not a script marker just because it contains a `c`.
    expect(
      matchBuiltinDestructiveRule('pwsh -ConfigurationName Microsoft.Exchange', 'posix'),
    ).toBeNull()
  })

  it('keeps Windows verbs and disk cmdlets out of the POSIX family', () => {
    expect(matchBuiltinDestructiveRule('rm build/a.txt', 'posix')).toBeNull()
    expect(matchBuiltinDestructiveRule('git rm -r --cached .', 'posix')).toBeNull()
    expect(matchBuiltinDestructiveRule('del /s x', 'posix')).toBeNull()
    expect(matchBuiltinDestructiveRule('Format-Volume -DriveLetter D', 'posix')).toBeNull()
  })

  it('takes the rule family from the host, not from the shell flavor', () => {
    // cmd.exe's flavor is 'posix' (that is how glob matching spells case sensitivity), so
    // deriving the family from it left every Windows verb unguarded the moment /config
    // switched the shell to cmd.
    const onWindows = process.platform === 'win32'
    const policy = { whitelist: [] as string[], blacklist: [] as string[] }
    expect(evaluateShellPolicy('del /s /q C:\\tmp\\*', policy, { flavor: 'posix' }).ok).toBe(
      !onWindows,
    )
  })

  it('evaluateShellPolicy treats a builtin hit as a blacklist hit (HITL can still approve)', () => {
    const policy = { whitelist: [] as string[], blacklist: [] as string[] }
    const blocked = evaluateShellPolicy('del /s C:\\tmp', policy, { family: 'win32' })
    expect(blocked.ok).toBe(false)
    if (!blocked.ok) {
      expect(blocked.kind).toBe('blacklist')
      expect(blocked.matchedRule).toBe('builtin:recursive-remove')
    }
    expect(
      evaluateShellPolicy('del /s C:\\tmp', policy, { family: 'win32', bypassBlacklist: true }),
    ).toEqual({ ok: true })
  })
})

describe('builtin destructive rules — wrapper, escape and encoded-command bypasses', () => {
  const posixPrefixBypasses = [
    'env FOO=1 rm -rf /tmp/x',
    'env -i FOO=1 rm -rf /tmp/x',
    'env -u HOME rm -rf /tmp/x',
    'env -S "rm -rf /tmp/x"',
    'env -S"rm -rf /tmp/x"',
    'env --split-string="rm -rf /tmp/x"',
    'env --split-string "rm -rf /tmp/x"',
    'FOO=1 rm -rf /tmp/x',
    '(rm -rf /tmp/x)',
    'sudo -u root rm -rf /tmp/x',
    'sudo -E rm -rf /tmp/x',
    'doas rm -rf /tmp/x',
    'command rm -rf /tmp/x',
    'nohup rm -rf /tmp/x',
    'time rm -rf /tmp/x',
    'nice -n 5 rm -rf /tmp/x',
    'nice -5 rm -rf /tmp/x',
    'exec rm -rf /tmp/x',
    'timeout 5 rm -rf /tmp/x',
    'setsid rm -rf /tmp/x',
    'stdbuf -oL rm -rf /tmp/x',
    'env bash -c "rm -rf /tmp/x"',
    'sudo bash -lc "rm -rf /tmp/x"',
    'nohup sh -c "rm -rf /tmp/x"',
  ]
  it.each(posixPrefixBypasses)('sees through prefix/wrapper: %s', (command) => {
    expect(matchBuiltinDestructiveRule(command, 'posix')?.rule).toBe('builtin:recursive-remove')
  })

  it.each([
    'env FOO=1 del /s /q C:\\tmp\\*',
    'FOO=1 del /s /q C:\\tmp\\*',
    '(del /s /q C:\\tmp\\*)',
    '@(Remove-Item -Recurse C:\\tmp)',
    'del /s/q C:\\tmp\\*',
    'rd /s/q C:\\tmp',
    'sudo -u admin Remove-Item -Recurse C:\\tmp',
    'command del /s /q C:\\tmp\\*',
    'nohup cmd /c "del /s /q C:\\tmp\\*"',
    'time pwsh -NoProfile -Command "Remove-Item -Recurse C:\\tmp"',
    'nice -n 5 rd /s C:\\tmp',
    'exec Format-Volume -DriveLetter D',
  ])('sees through prefix/wrapper on Windows: %s', (command) => {
    expect(matchBuiltinDestructiveRule(command, 'win32')).not.toBeNull()
  })

  it.each([
    // An escaped quote must not open a quote state that swallows the `;`.
    'echo \\" ; del /s /q *',
    'echo `" ; del /s /q *',
    // `\"` inside a double-quoted string does not end it.
    'echo "a\\"b" && del /s /q *',
    // PowerShell backtick-escaped quote inside double quotes does not end it.
    'echo "a`"b" ; del /s /q *',
  ])('does not hide a command behind an escaped quote: %s', (command) => {
    expect(matchBuiltinDestructiveRule(command, 'win32')?.rule).toBe('builtin:recursive-remove')
  })

  it('checks command substitutions and pipelines', () => {
    for (const command of [
      'echo ok | rm -rf /tmp/x',
      'echo $(rm -rf /tmp/x)',
      'echo `rm -rf /tmp/x`',
      'echo "$(rm -rf /tmp/x)"',
    ]) {
      expect(matchBuiltinDestructiveRule(command, 'posix')?.rule, command).toBe(
        'builtin:recursive-remove',
      )
    }
    expect(
      matchBuiltinDestructiveRule('Write-Output $(Remove-Item -Recurse C:\\tmp)', 'win32')?.rule,
    ).toBe('builtin:recursive-remove')
  })

  it('decodes PowerShell -EncodedCommand and its abbreviations', () => {
    const encoded = Buffer.from('Remove-Item -Recurse C:\\tmp', 'utf16le').toString('base64')
    for (const command of [
      `pwsh -EncodedCommand ${encoded}`,
      `pwsh -NoProfile -ENC ${encoded}`,
      `pwsh -e ${encoded}`,
      `pwsh -ec ${encoded}`,
      `powershell -encodedcommand:${encoded}`,
      `pwsh -Command "Write-Output hi"; pwsh -EncodedCommand ${encoded}`,
    ]) {
      expect(matchBuiltinDestructiveRule(command, 'win32')?.rule, command).toBe(
        'builtin:recursive-remove',
      )
    }
    const benign = Buffer.from('Write-Output hi', 'utf16le').toString('base64')
    expect(matchBuiltinDestructiveRule(`pwsh -e ${benign}`, 'win32')).toBeNull()
  })

  it('requires approval when an encoded command cannot be decoded', () => {
    for (const command of [
      'pwsh -EncodedCommand not-base64!!',
      'pwsh -EncodedCommand',
      'powershell -enc aGVsbG8',
      'pwsh -e',
    ]) {
      const hit = matchBuiltinDestructiveRule(command, 'win32')
      expect(hit?.rule, command).toBe('builtin:encoded-command')
    }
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
