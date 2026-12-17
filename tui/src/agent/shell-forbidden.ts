// agent/shell-forbidden.ts — hardcoded ban on deleting OS roots and critical system paths (pure).
import type { BuiltinShellRule, ShellPolicyFamily } from './shell-policy.js'

const DELETE_VERBS_POSIX = new Set(['rm', 'rmdir', 'unlink', 'shred'])
const DELETE_VERBS_WIN32 = new Set([
  'rm',
  'rmdir',
  'unlink',
  'shred',
  'del',
  'erase',
  'rd',
  'remove-item',
  'ri',
])

const CMD_SWITCH_VERBS = new Set(['del', 'erase', 'rd', 'rmdir'])

/**
 * POSIX OS directories where deleting the directory itself OR anything inside is forbidden.
 * Note: `/tmp`, `/var`, `/home`, `/Users`, `/opt`, `/root`, `/run` are NOT in this recursive
 * set so deleting project/temp subdirectories like `/tmp/demo` or `/home/alice/repo/dist`
 * stays allowed; only deleting those top-level roots themselves (or `/*`) is blocked below.
 */
const POSIX_CRITICAL_TREES = new Set([
  '/bin',
  '/sbin',
  '/boot',
  '/dev',
  '/etc',
  '/lib',
  '/lib32',
  '/lib64',
  '/libx32',
  '/proc',
  '/sys',
  '/usr',
  '/private/etc',
  '/private/var/db',
])

const POSIX_CRITICAL_TREES_CI = new Set(['/system', '/library'])

/** POSIX top-level roots where deleting the directory itself or `dir/*` is forbidden. */
const POSIX_PROTECTED_ROOTS = new Set([
  '/',
  '/root',
  '/run',
  '/var',
  '/home',
  '/users',
  '/tmp',
  '/opt',
  '/applications',
  '/mnt',
  '/media',
  '/srv',
])

/** Windows OS directories (drive-relative, lowercase) where deleting dir or any subpath is forbidden. */
const WIN32_CRITICAL_TREES = new Set([
  'windows',
  'program files',
  'program files (x86)',
  'programdata',
  'recovery',
  'boot',
  'efi',
  'system volume information',
  '$recycle.bin',
])

/** Windows env-var prefixes that map directly to critical OS directories (dir or any subpath). */
const WIN32_CRITICAL_ENV_PREFIXES = [
  '%systemroot%',
  '%windir%',
  '%programfiles%',
  '%programfiles(x86)%',
  '%programdata%',
  '$env:systemroot',
  '$env:windir',
  '$env:programfiles',
  '$env:programdata',
]

/** Windows env-var prefixes where deleting the root itself or `\*` is forbidden (subpaths allowed). */
const WIN32_PROTECTED_ENV_ROOTS = [
  '%systemdrive%',
  '%userprofile%',
  '$env:systemdrive',
  '$env:userprofile',
]

function stripWrappingQuotes(token: string): string {
  const t = token.trim()
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1).trim()
  }
  return t
}

/** Resolve `.` and `..` segments on an already slash-normalized absolute POSIX path. */
function normalizePosixAbsolute(path: string): string {
  const parts = path.split('/')
  const stack: string[] = []
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') {
      stack.pop()
      continue
    }
    stack.push(part)
  }
  return `/${stack.join('/')}`
}

/** Resolve `.` and `..` segments on a Windows drive-qualified path (`c:/a/b`). */
function normalizeWinDrivePath(drive: string, rest: string): string {
  const parts = rest.split('/')
  const stack: string[] = []
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') {
      stack.pop()
      continue
    }
    stack.push(part)
  }
  return `${drive}:/${stack.join('/')}`
}

function stripWildcardTail(path: string): { base: string; wildcard: boolean } {
  const trimmed = path.replace(/\/+$/, '')
  if (trimmed === '/*' || trimmed === '/.*') return { base: '/', wildcard: true }
  const m = /^(.*)\/(\*|\.\*|\*\.\*)$/.exec(trimmed)
  if (m) {
    const base = m[1] || '/'
    return { base, wildcard: true }
  }
  return { base: trimmed || '/', wildcard: false }
}

function isPosixTargetForbidden(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null

  // Home directory root itself (`~`, `~/`, `~/*`, `$HOME`, `$HOME/*`, `${HOME}`).
  if (/^(~|\$home|\$\{home\})(\/(\*|\.\*)?)?$/i.test(trimmed)) {
    return trimmed
  }

  if (!trimmed.startsWith('/')) return null
  const collapsed = trimmed.replace(/\/+/g, '/')
  const { base } = stripWildcardTail(collapsed)
  const norm = normalizePosixAbsolute(base)
  const lower = norm.toLowerCase()

  if (norm === '/') return '/'
  if (POSIX_PROTECTED_ROOTS.has(lower)) return norm
  // Exact user home directory (`/home/<user>` or `/Users/<user>`) or `/*` — subpaths allowed.
  if (/^\/(home|users)\/[^/]+$/.test(lower)) return norm

  for (const tree of POSIX_CRITICAL_TREES) {
    if (norm === tree || norm.startsWith(`${tree}/`)) return norm
  }
  for (const tree of POSIX_CRITICAL_TREES_CI) {
    if (lower === tree || lower.startsWith(`${tree}/`)) return norm
  }
  return null
}

function isWin32TargetForbidden(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const slashed = trimmed.replace(/\\+/g, '/').replace(/\/+/g, '/')
  const lower = slashed.toLowerCase()

  // Bare drive-root references (`\` or `\*`).
  if (lower === '/' || lower === '/*' || lower === '/*.*') return trimmed

  // Critical Windows env-var trees (`%SystemRoot%`, `$env:windir\System32`, etc.).
  for (const prefix of WIN32_CRITICAL_ENV_PREFIXES) {
    if (lower === prefix || lower.startsWith(`${prefix}/`)) return trimmed
  }

  // Protected Windows env-var roots (`%SystemDrive%\*`, `$env:USERPROFILE`, etc. — subpaths allowed).
  for (const root of WIN32_PROTECTED_ENV_ROOTS) {
    const bare = lower.replace(/\/+$/, '')
    if (bare === root || bare === `${root}/*` || bare === `${root}/*.*`) return trimmed
  }

  // Drive-qualified path: `C:`, `C:\`, `C:\*`, `C:\Windows\System32`, etc.
  const driveMatch = /^([a-z]):(?:\/(.*))?$/.exec(lower)
  if (!driveMatch) return null
  const drive = driveMatch[1]!
  const rawRest = driveMatch[2] ?? ''
  const withoutTrailing = rawRest.replace(/\/+$/, '')
  if (!withoutTrailing || withoutTrailing === '*' || withoutTrailing === '*.*') {
    return `${drive.toUpperCase()}:\\`
  }

  const wildcardTail = /\/(\*|\*\.\*)$/.test(`/${withoutTrailing}`)
  const cleanRest = wildcardTail
    ? withoutTrailing.replace(/(?:^|\/)(\*|\*\.\*)$/, '')
    : withoutTrailing
  const normalized = normalizeWinDrivePath(drive, cleanRest)
  const rel = normalized.slice(3) // strip `c:/`

  if (!rel) return `${drive.toUpperCase()}:\\`
  const firstSeg = rel.split('/')[0]!
  if (WIN32_CRITICAL_TREES.has(firstSeg)) return trimmed
  // `C:\Users` or `C:\Users\<name>` exact root (or `\*`), while subpaths remain allowed.
  if (rel === 'users' || /^users\/[^/]+$/.test(rel)) return trimmed
  return null
}

/** Check whether a single path target is a hardcoded forbidden system root or critical location. */
export function matchForbiddenDeleteTarget(
  rawTarget: string,
  family: ShellPolicyFamily,
): string | null {
  const unquoted = stripWrappingQuotes(rawTarget)
  if (!unquoted) return null
  if (family === 'win32') {
    const winHit = isWin32TargetForbidden(unquoted)
    if (winHit) return winHit
  }
  return isPosixTargetForbidden(unquoted)
}

function isCmdSwitchToken(token: string): boolean {
  // cmd switches look like `/s`, `/q`, `/f`, `/s/q`, `/a:h`. Never treat `/`, `/*`, or `/etc` as switches.
  if (!token.startsWith('/') || token.length < 2) return false
  return /^\/[a-z](?::[^\s/]+)?(?:\/[a-z](?::[^\s/]+)?)*$/i.test(token)
}

function splitUnquotedCommas(token: string): string[] {
  const out: string[] = []
  let buf = ''
  let quote: '"' | "'" | null = null
  for (let i = 0; i < token.length; i++) {
    const ch = token[i]!
    if (quote) {
      buf += ch
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      buf += ch
      continue
    }
    if (ch === ',') {
      if (buf.trim()) out.push(buf.trim())
      buf = ''
      continue
    }
    buf += ch
  }
  if (buf.trim()) out.push(buf.trim())
  return out
}

/** Extract path arguments from a delete command's token list. */
function extractDeleteTargets(tokens: string[], verb: string, family: ShellPolicyFamily): string[] {
  const targets: string[] = []
  let afterDoubleDash = false
  let expectPathValue = false
  const isPwshRemove =
    verb === 'remove-item' || verb === 'ri' || (family === 'win32' && verb === 'rm')
  const isCmdVerb = family === 'win32' && CMD_SWITCH_VERBS.has(verb)

  for (const raw of tokens.slice(1)) {
    const token = raw.trim()
    if (!token) continue
    if (expectPathValue) {
      expectPathValue = false
      targets.push(...(isPwshRemove ? splitUnquotedCommas(token) : [token]))
      continue
    }
    if (!afterDoubleDash && token === '--') {
      afterDoubleDash = true
      continue
    }
    if (!afterDoubleDash) {
      const lower = token.toLowerCase()
      if (lower === '--no-preserve-root') {
        targets.push('/')
        continue
      }
      if (isPwshRemove) {
        if (lower === '-path' || lower === '-literalpath') {
          expectPathValue = true
          continue
        }
        const colonPath = /^-(?:literal)?path:(.+)$/i.exec(token)
        if (colonPath?.[1]) {
          targets.push(...splitUnquotedCommas(colonPath[1]))
          continue
        }
      }
      if (token.startsWith('-')) continue
      if (isCmdVerb && isCmdSwitchToken(token)) continue
    }
    targets.push(...(isPwshRemove ? splitUnquotedCommas(token) : [token]))
  }
  return targets
}

/** Check whether a parsed command segment attempts to delete a system root or critical OS path. */
export function matchForbiddenSystemDeleteVerb(
  tokens: string[],
  verb: string,
  family: ShellPolicyFamily,
): BuiltinShellRule | null {
  if (verb === 'find') {
    const hasDelete = tokens.slice(1).some((t) => t.toLowerCase() === '-delete')
    if (!hasDelete) return null
    for (const token of tokens.slice(1)) {
      if (token.startsWith('-') || token === '!' || token === '(' || token === ')') break
      const hit = matchForbiddenDeleteTarget(token, family)
      if (hit) {
        return {
          rule: 'builtin:forbidden-system-delete',
          reason: `禁止删除系统根目录或系统关键位置：${hit}`,
        }
      }
    }
    return null
  }

  const verbs = family === 'win32' ? DELETE_VERBS_WIN32 : DELETE_VERBS_POSIX
  if (!verbs.has(verb)) return null

  const targets = extractDeleteTargets(tokens, verb, family)
  for (const target of targets) {
    const hit = matchForbiddenDeleteTarget(target, family)
    if (hit) {
      return {
        rule: 'builtin:forbidden-system-delete',
        reason: `禁止删除系统根目录或系统关键位置：${hit}`,
      }
    }
  }
  return null
}
