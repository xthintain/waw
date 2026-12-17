import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

/**
 * The remote side of the edit ledger's line count.
 *
 * The agent runs the command in the remote host's own shell: POSIX sh on
 * Unix-like hosts, PowerShell on Windows. Running the matching flavor locally
 * is the point: the count must match `tui/src/agent/file-edit-ledger.ts`'s
 * `\r?\n` split, and an off-by-one would show a remote write as one line
 * shorter than the same write made locally.
 */
type LineCountModule = {
  LINE_COUNT_MAX_BYTES: number
  lineCountCommand(path: string, flavor?: 'posix' | 'windows'): string
  parseLineCount(stdout: string): { lines: number } | { reason: string }
}

async function load(): Promise<LineCountModule> {
  // Plugin files are ESM `.mjs` without types; same pattern as remote-rpc.test.ts.
  return (await import('./remote-exec.mjs' as string)) as LineCountModule
}

const dirs: string[] = []

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'waw-remote-lines-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const IS_WINDOWS = process.platform === 'win32'

/** Run a generated remote command on the same kind of local shell it targets. */
function runLineCount(command: string): string {
  return IS_WINDOWS
    ? execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
        encoding: 'utf8',
        windowsHide: true,
      })
    : execFileSync('/bin/sh', ['-c', command], { encoding: 'utf8' })
}

async function measure(path: string): Promise<{ lines: number } | { reason: string }> {
  const mod = await load()
  return mod.parseLineCount(
    runLineCount(mod.lineCountCommand(path, IS_WINDOWS ? 'windows' : 'posix')),
  )
}

describe('lineCountCommand — Windows', () => {
  it('measures through PowerShell with the same arithmetic', async () => {
    const mod = await load()
    const command = mod.lineCountCommand('C:/Users/q/ws/a.txt', 'windows')
    expect(command).toContain("Test-Path -LiteralPath 'C:/Users/q/ws/a.txt' -PathType Leaf")
    expect(command).toContain('[IO.File]::ReadAllText')
    expect(command).toContain('TOOBIG')
    expect(command).toContain('NOTFILE')
    expect(command).toContain('MISSING')
    expect(command).not.toContain('wc -l')
  })
})

describe('lineCountCommand', () => {
  it('counts a trailing newline the way the local ledger does', async () => {
    const dir = scratch()
    const path = join(dir, 'trailing.txt')
    writeFileSync(path, 'a\nb\nc\n')
    // split(/\r?\n/) on "a\nb\nc\n" is ["a","b","c",""] — four entries.
    expect(await measure(path)).toEqual({ lines: 4 })
  })

  it('counts a file without a trailing newline exactly', async () => {
    const dir = scratch()
    const path = join(dir, 'plain.txt')
    writeFileSync(path, 'a\nb\nc')
    expect(await measure(path)).toEqual({ lines: 3 })
  })

  it('counts CRLF and an empty file like the local ledger', async () => {
    const dir = scratch()
    const crlf = join(dir, 'crlf.txt')
    writeFileSync(crlf, 'a\r\nb\r\n')
    expect(await measure(crlf)).toEqual({ lines: 3 })
    const empty = join(dir, 'empty.txt')
    writeFileSync(empty, '')
    expect(await measure(empty)).toEqual({ lines: 0 })
  })

  it('survives a path with spaces and quotes', async () => {
    const dir = scratch()
    const path = join(dir, "it's a file; rm -rf ~.txt")
    writeFileSync(path, 'one\ntwo\n')
    expect(await measure(path)).toEqual({ lines: 3 })
  })

  it('reports a missing path and a directory instead of inventing zero', async () => {
    const dir = scratch()
    expect(await measure(join(dir, 'never-written.txt'))).toEqual({ reason: 'missing' })
    const sub = join(dir, 'sub')
    mkdirSync(sub)
    expect(await measure(sub)).toEqual({ reason: 'not-file' })
  })

  it('gives up above the size cap rather than reading a huge file', async () => {
    const mod = await load()
    const command = mod.lineCountCommand('/tmp/whatever')
    expect(command).toContain(String(mod.LINE_COUNT_MAX_BYTES))
  })
})

describe('parseLineCount', () => {
  it('reads a padded count', async () => {
    const mod = await load()
    expect(mod.parseLineCount('  42\n')).toEqual({ lines: 42 })
  })

  it('treats anything unrecognised as an error, not as zero', async () => {
    const mod = await load()
    expect(mod.parseLineCount('')).toEqual({ reason: 'error' })
    expect(mod.parseLineCount('wc: cannot read')).toEqual({ reason: 'error' })
  })
})

type CodeModule = {
  buildRemoteCodeCommand(
    call: { name: string; args?: Record<string, unknown> },
    opts?: { flavor?: 'posix' | 'windows'; codemapBin?: string; workspaceRoot?: string },
  ): string
  resolveRemoteCodePath(workspaceRoot: string, path: string, flavor?: 'posix' | 'windows'): string
}

async function codeModule(): Promise<CodeModule> {
  return (await import('./remote-exec.mjs' as string)) as CodeModule
}

describe('remote code command injection hardening (SEC-017)', () => {
  it('quotes path/ref as shell literals instead of JSON', async () => {
    const mod = await codeModule()
    const payload = "a\"; $(id); `whoami` 'x'.js"
    const syntax = mod.buildRemoteCodeCommand(
      { name: 'code::syntax', args: { path: payload } },
      { flavor: 'posix' },
    )
    expect(syntax).toContain(`'a"; $(id); \`whoami\` '\\''x'\\''.js'`)
    expect(syntax).not.toContain(JSON.stringify(payload))
    expect(syntax).toContain('node --check -- ')

    const ts = mod.buildRemoteCodeCommand(
      { name: 'code::syntax', args: { path: '${(id)}.ts' } },
      { flavor: 'posix' },
    )
    expect(ts).toContain("'${(id)}.ts'")

    const map = mod.buildRemoteCodeCommand(
      { name: 'code::map', args: { mode: 'structure', path: '$(id)`whoami`' } },
      { flavor: 'posix', codemapBin: '/usr/local/bin/codemap' },
    )
    expect(map).toContain('/usr/local/bin/codemap')
    expect(map).toContain("'$(id)`whoami`'")
    expect(map).not.toContain(JSON.stringify('$(id)`whoami`'))

    const ref = mod.buildRemoteCodeCommand(
      { name: 'code::map', args: { mode: 'diff', ref: "main'; id; '" } },
      { flavor: 'posix', codemapBin: 'codemap' },
    )
    expect(ref).toContain("--ref='main'\\''; id; '\\'''")
  })

  it('uses PowerShell smart-quote-safe quoting and rejects NUL', async () => {
    const mod = await codeModule()
    const payload = 'it\u2019s; $(id) `whoami`'
    const pwsh = mod.buildRemoteCodeCommand(
      { name: 'code::syntax', args: { path: `C:/ws/${payload}.js` } },
      { flavor: 'windows' },
    )
    expect(pwsh).toContain('[char]0x2019')
    expect(pwsh).toContain('node --check -- ')
    expect(pwsh).not.toContain('\u2019')
    expect(() =>
      mod.buildRemoteCodeCommand(
        { name: 'code::syntax', args: { path: 'bad\u0000name' } },
        { flavor: 'posix' },
      ),
    ).toThrow(/NUL/)
  })
})

describe('remote code path confinement (SEC-147)', () => {
  it('resolves relative paths against the workspace root and rejects escapes', async () => {
    const mod = await codeModule()
    expect(mod.resolveRemoteCodePath('/srv/ws', 'src/app.ts', 'posix')).toBe('/srv/ws/src/app.ts')
    expect(mod.resolveRemoteCodePath('/srv/ws', '.', 'posix')).toBe('/srv/ws')
    expect(() => mod.resolveRemoteCodePath('/srv/ws', '../secret', 'posix')).toThrow(/escapes/)
    expect(() => mod.resolveRemoteCodePath('/srv/ws', 'a/../../secret', 'posix')).toThrow(/escapes/)
    expect(() => mod.resolveRemoteCodePath('/srv/ws', '/etc/passwd', 'posix')).toThrow(/escapes/)
    expect(mod.resolveRemoteCodePath('C:/ws', 'src/app.ts', 'windows')).toBe('C:/ws/src/app.ts')
    expect(() => mod.resolveRemoteCodePath('C:/ws', '../other', 'windows')).toThrow(/escapes/)
    expect(() => mod.resolveRemoteCodePath('C:/ws', 'D:/other/file.ts', 'windows')).toThrow(
      /escapes/,
    )
  })

  it('applies confinement to code::map and code::syntax commands', async () => {
    const mod = await codeModule()
    const syntax = mod.buildRemoteCodeCommand(
      { name: 'code::syntax', args: { path: 'src/a.js' } },
      { flavor: 'posix', workspaceRoot: '/srv/ws' },
    )
    expect(syntax).toContain("'/srv/ws/src/a.js'")
    const map = mod.buildRemoteCodeCommand(
      { name: 'code::map', args: { mode: 'structure', path: 'src' } },
      { flavor: 'posix', codemapBin: 'codemap', workspaceRoot: '/srv/ws' },
    )
    expect(map).toContain("'/srv/ws/src'")
    expect(() =>
      mod.buildRemoteCodeCommand(
        { name: 'code::syntax', args: { path: '../../etc/passwd' } },
        { flavor: 'posix', workspaceRoot: '/srv/ws' },
      ),
    ).toThrow(/escapes/)
    expect(() =>
      mod.buildRemoteCodeCommand(
        { name: 'code::map', args: { mode: 'deps', path: '../outside' } },
        { flavor: 'posix', codemapBin: 'codemap', workspaceRoot: '/srv/ws' },
      ),
    ).toThrow(/escapes/)
  })
})
