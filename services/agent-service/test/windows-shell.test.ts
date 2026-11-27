import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { curlBinary, shellKindHint } from '../src/shared/run-shell'
import { pickWindowsShell, probeOnPath } from '../src/shared/windows-shell'

describe('pickWindowsShell', () => {
  const only = (found: string) => (exe: string) => exe === found

  it('uses pwsh 7 when the machine has it', () => {
    expect(pickWindowsShell({}, only('pwsh.exe'))).toBe('pwsh.exe')
  })

  it('falls back to the in-box PowerShell 5.1 when pwsh is missing', () => {
    // Windows 11 ships powershell.exe, not pwsh.exe. Choosing pwsh blind left
    // every run-shell tool with ENOENT on a machine without PowerShell 7.
    expect(pickWindowsShell({}, only('powershell.exe'))).toBe('powershell.exe')
  })

  it('trusts a pinned WAW_PWSH_PATH without probing', () => {
    let probed = false
    const shell = pickWindowsShell({ WAW_PWSH_PATH: 'C:\\PowerShell\\7\\pwsh.exe' }, () => {
      probed = true
      return false
    })
    expect(shell).toBe('C:\\PowerShell\\7\\pwsh.exe')
    expect(probed).toBe(false)
  })

  it('keeps naming pwsh when neither PowerShell is on PATH, so the error says what is expected', () => {
    expect(pickWindowsShell({}, () => false)).toBe('pwsh.exe')
  })
})

describe('probeOnPath', () => {
  it('finds an executable a real PATH directory lists', () => {
    const dir = mkdtempSync(join(tmpdir(), 'waw-probe-'))
    try {
      writeFileSync(join(dir, 'pwsh.exe'), '')
      expect(probeOnPath('pwsh.exe', { PATH: dir })).toBe(true)
      expect(probeOnPath('nope.exe', { PATH: dir })).toBe(false)
      expect(probeOnPath('pwsh.exe', { PATH: [dir, join(dir, 'missing')].join(delimiter) })).toBe(
        true,
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('tolerates quoted PATH entries and the `Path` spelling', () => {
    const dir = mkdtempSync(join(tmpdir(), 'waw-probe-'))
    try {
      writeFileSync(join(dir, 'powershell.exe'), '')
      expect(probeOnPath('powershell.exe', { PATH: `"${dir}"` })).toBe(true)
      expect(probeOnPath('powershell.exe', { Path: dir })).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('sees an App Execution Alias that stat() reports as missing', () => {
    // The winget / Store install of PowerShell 7 is a reparse point: `existsSync`
    // says false (EACCES/ENOENT) while the directory listing sees the name. That
    // is the exact case that would silently downgrade every command to 5.1.
    // A dangling symlink reproduces the two views without that install.
    const dir = mkdtempSync(join(tmpdir(), 'waw-alias-'))
    const alias = join(dir, 'pwsh.exe')
    try {
      symlinkSync(join(dir, 'not-created-yet.exe'), alias)
    } catch {
      return // creating a symlink needs a privilege this host did not grant
    }
    try {
      expect(existsSync(alias)).toBe(false)
      expect(probeOnPath('pwsh.exe', { PATH: dir })).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('shellKindHint', () => {
  it('names the PowerShell that will actually run, not always pwsh 7+', () => {
    if (process.platform !== 'win32') {
      expect(shellKindHint({})).toBe('Linux 走 POSIX sh')
      return
    }
    // Nothing on PATH: keep naming what was expected, so a failure is legible.
    expect(shellKindHint({ PATH: '' })).toContain('pwsh 7+')
    expect(shellKindHint({ WAW_SHELL_EXECUTABLE: 'cmd' })).toContain('cmd')
    // 5.1 does not parse `&&` / `??`, so the hint has to say so.
    const ps51 = join(
      process.env.SystemRoot ?? 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe',
    )
    if (existsSync(ps51)) {
      expect(shellKindHint({ WAW_SHELL_EXECUTABLE: ps51 })).toContain('5.1')
    }
  })
})

describe('curlBinary', () => {
  it('names curl.exe on Windows so PowerShell 5.1 does not hand it the Invoke-WebRequest alias', () => {
    expect(curlBinary('win32')).toBe('curl.exe')
    expect(curlBinary('linux')).toBe('curl')
    expect(curlBinary('darwin')).toBe('curl')
  })
})
