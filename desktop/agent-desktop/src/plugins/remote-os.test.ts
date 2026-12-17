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
  browseRoot(flavor: 'posix' | 'windows', info?: { home?: string; drives?: string[] }): string
  normalizeArch(value: unknown): string
  normalizeDrives(values: unknown[]): string[]
  parseWindowsProbe(
    output: string,
  ): { home: string; arch: string; drives: string[]; bins: string[] } | null
  parsePosixProbe(
    output: string,
  ): { home: string; installed: boolean; osName: string; arch: string } | null
  remotePathInside(root: string, path: string, flavor?: 'posix' | 'windows'): boolean
  sameRemotePath(a: string, b: string, flavor?: 'posix' | 'windows'): boolean
  joinRemotePath(base: string, name: string): string
  psQuote(value: string): string
  psMkdir(path: string): string
  psScript(body: string, exe?: string): string
  powershellCommand(script: string, exe?: string): string
  remoteBinName(flavor: 'posix' | 'windows', sha8: string, arch?: string): string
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
    expect(os.browseRoot('posix')).toBe('/')
    // Windows starts at the drive HOME lives on, not at a hardcoded C:.
    expect(os.browseRoot('windows', { home: 'E:/Users/q', drives: ['C:/', 'E:/'] })).toBe('E:/')
    expect(os.browseRoot('windows', { home: 'E:/Users/q', drives: ['D:/'] })).toBe('D:/')
    expect(os.browseRoot('windows', { home: 'E:/Users/q' })).toBe('E:/')
    expect(os.browseRoot('windows', { drives: ['D:/', 'C:/'] })).toBe('C:/')
  })

  it('normalises processor spellings to GOARCH', async () => {
    const os = await load()
    expect(os.normalizeArch('AMD64')).toBe('amd64')
    expect(os.normalizeArch('x86_64')).toBe('amd64')
    expect(os.normalizeArch('ARM64')).toBe('arm64')
    expect(os.normalizeArch('aarch64')).toBe('arm64')
    expect(os.normalizeArch('x86')).toBe('386')
    expect(os.normalizeArch('')).toBe('')
  })

  it('canonicalises mounted drives and drops non-drive values', async () => {
    const os = await load()
    expect(os.normalizeDrives(['C:\\', 'd:/', 'C:', 'D:/workspace', '', 42])).toEqual([
      'C:/',
      'D:/',
    ])
    expect(os.normalizeDrives([])).toEqual([])
  })

  it('parses the Windows probe into home, arch, installed builds and drives', async () => {
    const os = await load()
    const output = [
      '__WAWHOME__C:\\Users\\qthin',
      '__WAWARCH__AMD64',
      '__WAWBIN__waw-remote-agent-windows-amd64-deadbeef.exe',
      '__WAWDRIVE__C:\\|System',
      '__WAWDRIVE__D:\\|Data',
      '',
    ].join('\r\n')
    expect(os.parseWindowsProbe(output)).toEqual({
      home: 'C:/Users/qthin',
      arch: 'amd64',
      bins: ['waw-remote-agent-windows-amd64-deadbeef.exe'],
      drives: ['C:/', 'D:/'],
    })
    // A host with no bin directory is still a valid probe.
    expect(os.parseWindowsProbe('__WAWHOME__C:\\Users\\q\r\n__WAWARCH__ARM64')).toEqual({
      home: 'C:/Users/q',
      arch: 'arm64',
      bins: [],
      drives: [],
    })
    // Garbage (cmd.exe's "The system cannot find the path specified.") is not a probe.
    expect(os.parseWindowsProbe('The system cannot find the path specified.')).toBeNull()
  })

  it('parses the POSIX probe including OS and arch', async () => {
    const os = await load()
    expect(os.parsePosixProbe('/home/oem__WAW__installed__WAW__Linux__WAW__x86_64')).toEqual({
      home: '/home/oem',
      installed: true,
      osName: 'linux',
      arch: 'amd64',
    })
    // Older probes only answered home + state.
    expect(os.parsePosixProbe('/srv/ws__WAW__missing')).toEqual({
      home: '/srv/ws',
      installed: false,
      osName: '',
      arch: '',
    })
    expect(os.parsePosixProbe('The system cannot find the path specified.')).toBeNull()
  })

  it('quotes for PowerShell by doubling single quotes', async () => {
    const os = await load()
    expect(os.psQuote('C:/a b')).toBe(`'C:/a b'`)
    expect(os.psQuote("C:/it's")).toBe(`'C:/it''s'`)
  })

  it('keeps PowerShell smart quotes from terminating a single-quoted literal (SEC-134)', async () => {
    const os = await load()
    const quoted = os.psQuote('C:/ws/it\u2019s; $(id) `whoami`')
    expect(quoted).toContain('[char]0x2019')
    expect(quoted).not.toContain('\u2019')
    expect(() => os.psQuote('bad\u0000path')).toThrow(/NUL/)
  })

  it('carries a script through cmd.exe as base64 UTF-16LE', async () => {
    const os = await load()
    const script = "[Console]::OutputEncoding=[Text.Encoding]::UTF8\nWrite-Output '中文$x'"
    const command = os.powershellCommand(script)
    expect(command.startsWith('powershell -NoProfile -NonInteractive ')).toBe(true)
    // A host without Windows PowerShell gets the same bytes through pwsh.
    expect(os.powershellCommand(script, 'pwsh').startsWith('pwsh -NoProfile ')).toBe(true)
    const encoded = command.slice(command.indexOf('-EncodedCommand ') + '-EncodedCommand '.length)
    expect(Buffer.from(encoded, 'base64').toString('utf16le')).toBe(script)
    // No quote, `^`, backslash or newline ever reaches the remote shell parser.
    expect(command).not.toMatch(/['"`^\\\n]/)
  })

  it('names the remote binary per OS, arch and build on Windows', async () => {
    const os = await load()
    expect(os.remoteBinName('posix', 'deadbeef')).toBe('waw-remote-agent')
    expect(os.remoteBinName('windows', 'deadbeef', 'amd64')).toBe(
      'waw-remote-agent-windows-amd64-deadbeef.exe',
    )
    expect(os.remoteBinName('windows', 'deadbeef', 'ARM64')).toBe(
      'waw-remote-agent-windows-arm64-deadbeef.exe',
    )
    expect(() => os.remoteBinName('windows', 'deadbeef')).toThrow(/arch/)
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

describe('remote probe target whitelist (SEC-016)', () => {
  it('rejects malicious or unknown uname values', async () => {
    const os = await load()
    expect(
      os.parsePosixProbe('/home/o__WAW__installed__WAW__../../.ssh/id_rsa__WAW__x86_64'),
    ).toBeNull()
    expect(os.parsePosixProbe('/home/o__WAW__installed__WAW__Linux__WAW__../../escape')).toBeNull()
    expect(os.parsePosixProbe('/home/o__WAW__installed__WAW__FreeBSD__WAW__amd64')).toBeNull()
    expect(os.parsePosixProbe('/home/o__WAW__installed__WAW__linux__WAW__mips')).toBeNull()
  })
})
