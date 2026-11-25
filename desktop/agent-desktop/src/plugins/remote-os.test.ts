import { describe, expect, it } from 'vitest'

/**
 * The SSH bridge's copy of the remote OS rules. The host mirror
 * (`tui/src/agent/remote/flavor.test.ts`) carries the same path vectors; these
 * tests add the bootstrap-only pieces (PowerShell command, binary name).
 */
type RemoteOs = {
  toForwardSlashes(value: unknown): string
  isWindowsRoot(value: unknown): boolean
  remoteFlavorOf(root: unknown): 'posix' | 'windows'
  isAbsoluteRemoteRoot(value: unknown): boolean
  normalizeRemoteRoot(root: unknown): string
  browseRoot(flavor: 'posix' | 'windows'): string
  normalizeDrives(values: unknown[]): string[]
  parseWindowsProbe(output: string): { home: string; installed: boolean; drives: string[] } | null
  remotePathInside(root: string, path: string, flavor?: 'posix' | 'windows'): boolean
  sameRemotePath(a: string, b: string, flavor?: 'posix' | 'windows'): boolean
  joinRemotePath(base: string, name: string): string
  psQuote(value: string): string
  psMkdir(path: string): string
  psScript(body: string): string
  powershellCommand(script: string): string
  remoteBinName(flavor: 'posix' | 'windows', sha8: string): string
  remoteLocation(host: string, root: string): string | null
}

async function load(): Promise<RemoteOs> {
  // Plugin files are ESM `.mjs` without types; same pattern as remote-exec.test.ts.
  return (await import('./remote-os.mjs' as string)) as RemoteOs
}

describe('remote-os', () => {
  it('recognises Windows roots and normalises them', async () => {
    const os = await load()
    expect(os.isWindowsRoot('C:/Users/qthin')).toBe(true)
    expect(os.isWindowsRoot('c:\\Users\\qthin')).toBe(true)
    expect(os.isWindowsRoot('/data/ws')).toBe(false)
    expect(os.isWindowsRoot('C:')).toBe(false)
    expect(os.isAbsoluteRemoteRoot('C:/ws')).toBe(true)
    expect(os.isAbsoluteRemoteRoot('/data/ws')).toBe(true)
    expect(os.isAbsoluteRemoteRoot('C:relative')).toBe(false)
    expect(os.normalizeRemoteRoot('C:\\Users\\qthin\\ws\\')).toBe('C:/Users/qthin/ws')
    expect(os.normalizeRemoteRoot('c:/')).toBe('C:/')
    expect(os.normalizeRemoteRoot('/data/ws//')).toBe('/data/ws')
    expect(os.normalizeRemoteRoot('')).toBe('/')
    expect(os.toForwardSlashes('a\\b')).toBe('a/b')
  })

  it('compares containment and joins children per flavor', async () => {
    const os = await load()
    expect(os.remotePathInside('C:/ws', 'c:/WS/sub')).toBe(true)
    expect(os.remotePathInside('C:/ws', 'C:/ws2')).toBe(false)
    expect(os.remotePathInside('C:/', 'C:/any')).toBe(true)
    expect(os.remotePathInside('/data/ws', '/data/ws/sub')).toBe(true)
    expect(os.sameRemotePath('C:/WS', 'c:/ws/')).toBe(true)
    expect(os.joinRemotePath('C:/', 'x')).toBe('C:/x')
    expect(os.joinRemotePath('/', 'x')).toBe('/x')
    expect(os.browseRoot('windows')).toBe('C:/')
    expect(os.browseRoot('posix')).toBe('/')
  })

  it('canonicalises mounted drives and drops non-drive values', async () => {
    const os = await load()
    expect(os.normalizeDrives(['C:\\', 'd:/', 'C:', 'D:/workspace', '', 42])).toEqual([
      'C:/',
      'D:/',
    ])
    expect(os.normalizeDrives([])).toEqual([])
  })

  it('parses the Windows probe into home, install state and drives', async () => {
    const os = await load()
    const output = [
      '__WAWHOME__C:\\Users\\qthin__WAW__installed',
      '__WAWDRIVE__C:\\|System',
      '__WAWDRIVE__D:\\|Data',
      '',
    ].join('\r\n')
    expect(os.parseWindowsProbe(output)).toEqual({
      home: 'C:/Users/qthin',
      installed: true,
      drives: ['C:/', 'D:/'],
    })
    // A missing agent is reported, not mistaken for installed.
    expect(
      os.parseWindowsProbe('__WAWHOME__C:\\Users\\q__WAW__missing\r\n__WAWDRIVE__C:\\|'),
    ).toEqual({ home: 'C:/Users/q', installed: false, drives: ['C:/'] })
    // Garbage (cmd.exe's "The system cannot find the path specified.") is not a probe.
    expect(os.parseWindowsProbe('The system cannot find the path specified.')).toBeNull()
  })

  it('quotes for PowerShell by doubling single quotes', async () => {
    const os = await load()
    expect(os.psQuote('C:/a b')).toBe(`'C:/a b'`)
    expect(os.psQuote("C:/it's")).toBe(`'C:/it''s'`)
  })

  it('carries a script through cmd.exe as base64 UTF-16LE', async () => {
    const os = await load()
    const script = "[Console]::OutputEncoding=[Text.Encoding]::UTF8\nWrite-Output '中文$x'"
    const command = os.powershellCommand(script)
    expect(command.startsWith('powershell -NoProfile -NonInteractive ')).toBe(true)
    const encoded = command.slice(command.indexOf('-EncodedCommand ') + '-EncodedCommand '.length)
    expect(Buffer.from(encoded, 'base64').toString('utf16le')).toBe(script)
    // No quote, `^`, backslash or newline ever reaches the remote shell parser.
    expect(command).not.toMatch(/['"`^\\\n]/)
  })

  it('names the remote binary per OS, versioned on Windows', async () => {
    const os = await load()
    expect(os.remoteBinName('posix', 'deadbeef')).toBe('waw-remote-agent')
    expect(os.remoteBinName('windows', 'deadbeef')).toBe(
      'waw-remote-agent-windows-amd64-deadbeef.exe',
    )
  })

  it('formats a project location for both flavors', async () => {
    const os = await load()
    expect(os.remoteLocation('oem', '/data/ws')).toBe('ssh://oem/data/ws')
    expect(os.remoteLocation('win', 'C:/Users/q/ws')).toBe('ssh://win/C:/Users/q/ws')
    expect(os.remoteLocation('win', 'C:\\Users\\q\\ws\\')).toBe('ssh://win/C:/Users/q/ws')
    expect(os.remoteLocation('win', 'C:/')).toBe('ssh://win/C:/')
    expect(os.remoteLocation('win', 'relative')).toBeNull()
  })

  it('creates directories literally and wraps bootstrap failures as plain text', async () => {
    const os = await load()
    expect(os.psMkdir('C:\\Users\\q\\.waw\\bin')).toBe(
      `[IO.Directory]::CreateDirectory('C:\\Users\\q\\.waw\\bin') | Out-Null`,
    )
    const command = os.psScript("Write-Output 'x'")
    const encoded = command.slice(command.indexOf('-EncodedCommand ') + '-EncodedCommand '.length)
    const decoded = Buffer.from(encoded, 'base64').toString('utf16le')
    expect(decoded).toContain("$ErrorActionPreference='Stop'")
    expect(decoded).toContain("$ProgressPreference='SilentlyContinue'")
    expect(decoded).toContain('catch {')
    expect(decoded).toContain('[Console]::Error.WriteLine')
  })
})
