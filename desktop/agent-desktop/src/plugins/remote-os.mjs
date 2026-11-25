/**
 * Remote host OS rules: paths, quoting and the PowerShell bootstrap command.
 *
 * The SSH bridge (this plugin directory) and the TUI host (`tui/src/agent/remote/flavor.ts`)
 * both need these rules. The host cannot import this file and this file cannot import
 * TypeScript, so the logic exists twice and the two test suites share the same vectors.
 *
 * A remote root is ALWAYS written with forward slashes, even on Windows
 * (`C:/Users/qthin/ws`). Windows accepts them in PowerShell cmdlets and git, and one
 * spelling keeps the `ssh://host/C:/…` location, the worker's `--workspace` and the
 * tool adapters in agreement.
 */

const DRIVE_ABS = /^[A-Za-z]:\//

export function toForwardSlashes(value) {
  return String(value ?? '').replace(/\\/g, '/')
}

/** `C:/x` or `c:\x`; `C:` alone is not a root (Windows reads it as that drive's cwd). */
export function isWindowsRoot(value) {
  return DRIVE_ABS.test(toForwardSlashes(value).trim())
}

export function remoteFlavorOf(root) {
  return isWindowsRoot(root) ? 'windows' : 'posix'
}

export function isAbsoluteRemoteRoot(value) {
  const text = toForwardSlashes(value).trim()
  return text.startsWith('/') || DRIVE_ABS.test(text)
}

/**
 * Canonical spelling: forward slashes, trailing slashes removed, drive letter upper-case.
 *
 * A drive root keeps its slash (`C:/`): `C:` means "this drive's current directory" in
 * Windows, a different place. Inside paths keep their case — Windows is case-insensitive
 * but does not report the on-disk spelling back to us.
 */
export function normalizeRemoteRoot(root) {
  const text = toForwardSlashes(root).trim()
  if (!text) return '/'
  if (DRIVE_ABS.test(text)) {
    const drive = `${text[0].toUpperCase()}:`
    const rest = text
      .slice(2)
      .replace(/\/+/g, '/')
      .replace(/\/+$/, '')
    return rest ? `${drive}${rest.startsWith('/') ? '' : '/'}${rest}` : `${drive}/`
  }
  const trimmed = text.replace(/\/+$/, '')
  return trimmed || '/'
}

/** Where the directory browser starts when no path is given. */
export function browseRoot(flavor) {
  return flavor === 'windows' ? 'C:/' : '/'
}

/**
 * The remote's drives, canonicalised for `--root` and for the drive switcher.
 *
 * Windows mounts one root per drive and a worker fenced to `C:/` answers
 * "path outside allowed roots" for `D:/…`, so a mature browser treats mounting
 * drives as separate top-level entries instead of one filesystem tree.
 */
export function normalizeDrives(values) {
  const out = []
  for (const value of Array.isArray(values) ? values : []) {
    const text = toForwardSlashes(value).trim()
    // Only a bare drive (`D:`, `D:\`, `D:/`); a path is not a drive. A bare
    // `D:` is that drive's current directory elsewhere, but as a DRIVE it is
    // the root, so put the slash back before normalising.
    if (!/^[A-Za-z]:[\\/]*$/.test(text)) continue
    const root = normalizeRemoteRoot(`${text.slice(0, 2)}/`)
    if (!out.some((drive) => sameRemotePath(drive, root, 'windows'))) out.push(root)
  }
  return out.sort((a, b) => a.localeCompare(b))
}

/**
 * Parse the Windows probe (see `probeWindowsHost` in the bridge).
 *
 * Line-oriented on purpose: Windows PowerShell 5.1 has no `ConvertTo-Json -AsArray`,
 * so a one-drive host would answer with an object where the code expects a list.
 * Each line carries its own marker and the drive is the field before the label.
 */
export function parseWindowsProbe(output) {
  const lines = String(output ?? '').split(/\r?\n/)
  const homeLine = lines.find((line) => line.startsWith('__WAWHOME__'))
  if (!homeLine) return null
  const body = homeLine.slice('__WAWHOME__'.length)
  const idx = body.lastIndexOf('__WAW__')
  if (idx < 0) return null
  const home = normalizeRemoteRoot(body.slice(0, idx))
  if (!DRIVE_ABS.test(home)) return null
  const installed = body.slice(idx + '__WAW__'.length).trim() === 'installed'
  const drives = normalizeDrives(
    lines
      .filter((line) => line.startsWith('__WAWDRIVE__'))
      .map((line) => line.slice('__WAWDRIVE__'.length).split('|')[0]),
  )
  return { home, installed, drives }
}

/** Does `path` sit at or below `root`? Windows compares without case. */
export function remotePathInside(root, path, flavor = remoteFlavorOf(root)) {
  const r = normalizeRemoteRoot(root)
  const p = normalizeRemoteRoot(path)
  if (flavor === 'windows') {
    const rr = r.toLowerCase()
    const pp = p.toLowerCase()
    return pp === rr || (rr.endsWith('/') ? pp.startsWith(rr) : pp.startsWith(`${rr}/`))
  }
  return p === r || r === '/' || p.startsWith(`${r}/`)
}

export function sameRemotePath(a, b, flavor = remoteFlavorOf(a)) {
  const left = normalizeRemoteRoot(a)
  const right = normalizeRemoteRoot(b)
  return flavor === 'windows' ? left.toLowerCase() === right.toLowerCase() : left === right
}

/** `base` + `name`, keeping drive roots (`C:/` + `x` → `C:/x`). */
export function joinRemotePath(base, name) {
  const root = normalizeRemoteRoot(base)
  const child = String(name ?? '').replace(/^\/+/, '')
  if (!child) return root
  return root.endsWith('/') ? `${root}${child}` : `${root}/${child}`
}

/**
 * (host, root) → `ssh://host/<root>`, the one spelling projects are stored by.
 * A Windows root needs a separator before the drive letter.
 */
export function remoteLocation(host, root) {
  const name = String(host ?? '').trim()
  if (!name || !/^[A-Za-z0-9._-]+$/.test(name) || !isAbsoluteRemoteRoot(root)) return null
  const dir = normalizeRemoteRoot(root)
  return dir.startsWith('/') ? `ssh://${name}${dir}` : `ssh://${name}/${dir}`
}

/** PowerShell single-quote. Doubling `'` is the language's own escape. */
export function psQuote(value) {
  return `'${String(value ?? '').replace(/'/g, "''")}'`
}

/** File-system paths inside PowerShell scripts: cmdlets accept `\` everywhere. */
export function psPath(path) {
  return String(path ?? '').replace(/\//g, '\\')
}

/**
 * One PowerShell invocation as an SSH remote command.
 *
 * The remote's default shell is cmd.exe on Windows; `-EncodedCommand` carries the script
 * as base64 (UTF-16LE), so cmd only ever sees `powershell … <base64>` — no quotes,
 * `^`-escapes or backslash mangling to get wrong.
 */
export function powershellCommand(script) {
  const encoded = Buffer.from(String(script ?? ''), 'utf16le').toString('base64')
  return `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${encoded}`
}

/**
 * UTF-8 both ways, no progress records, stop at the first error.
 *
 * Windows PowerShell writes its streams as CLIXML when they are redirected
 * (`#< CLIXML … _x000D_`), which turns a one-line failure into unreadable wire
 * text. `SilentlyContinue` drops the "Preparing modules for first use" progress
 * record, and `Stop` makes a cmdlet failure actually fail the remote command
 * (non-terminating errors otherwise leave the exit code at 0).
 */
export const PS_PRELUDE =
  '[Console]::OutputEncoding=[Text.Encoding]::UTF8\n' +
  "$ProgressPreference='SilentlyContinue'\n" +
  "$ErrorActionPreference='Stop'\n"

/** Create a directory literally (no wildcard interpretation, unlike -Path). */
export function psMkdir(path) {
  return `[IO.Directory]::CreateDirectory(${psQuote(path)}) | Out-Null`
}

/**
 * A one-shot bootstrap script: prelude + the body, with the failure written as
 * plain text instead of PowerShell's CLIXML error record.
 */
export function psScript(body) {
  return powershellCommand(
    `${PS_PRELUDE}try {\n${String(body ?? '')}\n} catch {\n[Console]::Error.WriteLine($_.Exception.Message)\nexit 1\n}\n`,
  )
}

/**
 * The versioned remote binary. Windows refuses to replace a running .exe, so the name
 * carries the local content hash and a new build lands beside the old one.
 */
export function remoteBinName(flavor, sha8) {
  return flavor === 'windows' ? `waw-remote-agent-windows-amd64-${sha8}.exe` : 'waw-remote-agent'
}
