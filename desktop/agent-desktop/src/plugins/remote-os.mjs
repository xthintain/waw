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

/** PowerShell single-quote. Doubling `'` is the language's own escape. */
export function psQuote(value) {
  return `'${String(value ?? '').replace(/'/g, "''")}'`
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

/** UTF-8 both ways: Windows PowerShell otherwise writes the console code page. */
export const PS_PRELUDE = "[Console]::OutputEncoding=[Text.Encoding]::UTF8\n"

/**
 * The versioned remote binary. Windows refuses to replace a running .exe, so the name
 * carries the local content hash and a new build lands beside the old one.
 */
export function remoteBinName(flavor, sha8) {
  return flavor === 'windows' ? `waw-remote-agent-windows-amd64-${sha8}.exe` : 'waw-remote-agent'
}
