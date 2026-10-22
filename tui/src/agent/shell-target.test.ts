/**
 * One place decides what shell this machine runs, so one place is tested for it.
 *
 * Both platforms are exercised from either host: `shellTarget` and `resolveShellTarget`
 * take the platform (or the env) as a parameter, which is the whole reason they can be
 * held to their promises on a Linux CI run and a Windows dev box alike.
 */
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SHELLS,
  POSIX_DEFAULT_SHELL,
  WIN32_DEFAULT_SHELL,
  resolveShellTarget,
  shellFlavorOf,
  shellHint,
  shellTarget,
  platformName,
} from './shell-target.js'

describe('shellTarget', () => {
  it('gives pwsh its own argv, with the command supplied separately', () => {
    const t = shellTarget('pwsh', 'win32')
    expect(t.executable).toBe('pwsh.exe')
    expect(t.argv).toEqual(['-NoProfile', '-NoLogo', '-NonInteractive'])
    expect(t.flavor).toBe('pwsh')
    // The command is NOT in argv here: run-shell appends it as an -EncodedCommand
    // payload, and a target that already carried a command would double it.
    expect(t.argv).not.toContain('-EncodedCommand')
  })

  it('gives POSIX shells `-c` and the bare name', () => {
    for (const name of ['bash', 'sh', 'zsh']) {
      const t = shellTarget(name, 'linux')
      expect(t.executable).toBe(name)
      expect(t.argv).toEqual(['-c'])
      expect(t.flavor).toBe('posix')
    }
  })

  it('uses /c for cmd, which is neither pwsh nor the POSIX `-c`', () => {
    const t = shellTarget('cmd', 'win32')
    expect(t.argv).toEqual(['/d', '/s', '/c'])
  })

  it('does not append .exe to a name on Linux', () => {
    expect(shellTarget('bash', 'linux').executable).toBe('bash')
    // Even when the name LOOKS like a Windows shell: the platform decides, not the name.
    expect(shellTarget('pwsh', 'linux').executable).toBe('pwsh')
  })

  it('lets an absolute path through untouched, and reads its flavor from the basename', () => {
    const t = shellTarget('/usr/bin/fish', 'linux')
    expect(t.executable).toBe('/usr/bin/fish')
    expect(t.flavor).toBe('posix')

    const p = shellTarget('C:\\Program Files\\PowerShell\\7\\pwsh.exe', 'win32')
    expect(p.flavor).toBe('pwsh')
    expect(p.executable).toBe('C:\\Program Files\\PowerShell\\7\\pwsh.exe')
  })

  it('reads flavor from the basename, not the whole path', () => {
    // A directory called `pwsh` must not turn an unrelated binary into PowerShell.
    expect(shellFlavorOf('/opt/pwsh/bin/fish')).toBe('posix')
    expect(shellFlavorOf('pwsh')).toBe('pwsh')
    expect(shellFlavorOf('pwsh.exe')).toBe('pwsh')
    expect(shellFlavorOf('/usr/bin/PWSH')).toBe('pwsh')
  })
})

describe('resolveShellTarget', () => {
  it('prefers WAW_SHELL_EXECUTABLE', () => {
    expect(resolveShellTarget({ WAW_SHELL_EXECUTABLE: 'zsh' }).name).toBe('zsh')
    expect(resolveShellTarget({ WAW_SHELL_EXECUTABLE: '/bin/dash' }).executable).toBe('/bin/dash')
  })

  it('falls back to the platform default', () => {
    // No env at all: the answer depends on where this test runs, so assert against the
    // same constant the resolver uses rather than a hard-coded platform.
    const expected = process.platform === 'win32' ? WIN32_DEFAULT_SHELL : POSIX_DEFAULT_SHELL
    expect(resolveShellTarget({}).name).toBe(expected)
  })

  it('still honours WAW_PWSH_PATH for pinning pwsh when PATH is empty', () => {
    if (process.platform !== 'win32') return
    const t = resolveShellTarget({ WAW_PWSH_PATH: 'C:\\pwsh\\pwsh.exe' })
    expect(t.executable).toBe('C:\\pwsh\\pwsh.exe')
    expect(t.flavor).toBe('pwsh')
  })
})

describe('DEFAULT_SHELLS', () => {
  it('offers only shells this platform can spawn', () => {
    const expected = process.platform === 'win32' ? WIN32_DEFAULT_SHELL : POSIX_DEFAULT_SHELL
    expect(DEFAULT_SHELLS).toContain(expected)
    // The cycle starts at the default, so the first choice is never a surprise.
    expect(DEFAULT_SHELLS[0]).toBe(expected)
    for (const s of DEFAULT_SHELLS) {
      expect(shellTarget(s).executable, `${s} resolves`).toBeTruthy()
    }
  })
})

describe('shellHint', () => {
  it('names the shell in force, and never promises a shell that is not running', () => {
    expect(shellHint(shellTarget('pwsh', 'win32'))).toContain('pwsh')
    const posix = shellHint(shellTarget('bash', 'linux'))
    expect(posix).toContain('bash')
    expect(posix).not.toContain('pwsh')
  })

  it('names the SHELL only — the platform is the caller’s to add', () => {
    // The system prompt writes "系统运行环境：<os> + <hint>", so a hint that also
    // carried the OS produced "Linux + Linux sh".
    for (const os of ['win32', 'linux', 'darwin'] as const) {
      for (const sh of ['pwsh', 'bash', 'sh']) {
        expect(shellHint(shellTarget(sh, os)), `${sh}@${os}`).not.toMatch(/Windows|Linux|macOS/)
      }
    }
  })
})

describe('platformName', () => {
  it('names the OS the way a human would', () => {
    expect(platformName('win32')).toBe('Windows')
    expect(platformName('darwin')).toBe('macOS')
    expect(platformName('linux')).toBe('Linux')
    expect(platformName('freebsd')).toBe('Linux') // the default, not a crash
  })
})
