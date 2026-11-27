// agent/shell-policy.ts — whitelist/blacklist matcher for shell::exec (pure).
import { shellFlavorOf, type ShellFlavor } from './shell-target.js'

export const SHELL_APPROVAL_REQUIRED = '__waw_shell_approval_required__' as const

export interface ShellApprovalRequiredPayload {
  [SHELL_APPROVAL_REQUIRED]: true
  command: string
  matchedRule: string
  reason: string
}

export function isShellApprovalRequiredPayload(
  value: unknown,
): value is ShellApprovalRequiredPayload {
  if (!value || typeof value !== 'object') return false
  const o = value as Record<string, unknown>
  return (
    o[SHELL_APPROVAL_REQUIRED] === true &&
    typeof o.command === 'string' &&
    typeof o.matchedRule === 'string'
  )
}

export interface ShellPolicyInput {
  whitelist: string[]
  blacklist: string[]
}

export type ShellPolicyDecision =
  | { ok: true }
  | { ok: false; kind: 'empty' | 'blacklist' | 'whitelist'; reason: string; matchedRule?: string }

/**
 * Destructive commands per shell family.
 *
 * Split rather than merged, because a rule written for one family is not merely
 * useless in the other — it is misleading. `del /s /q *` can never match a shell that
 * has no `del`, so on Linux it made the blacklist look longer than it was while
 * `sudo rm -rf /` walked past it. The two families name destruction differently and
 * each list has to say so in its own words.
 */
export const POSIX_BLACKLIST: string[] = [
  // Privilege escalation and raw device writes: nothing an agent should reach for.
  'sudo *',
  'sudo',
  'doas *',
  'doas',
  'mkfs*',
  'dd if=*',
  'dd of=*',
  // Recursive removal. Listed per flag spelling because globs match the line whole:
  // `rm -rf *` does not cover `rm -fr`, and neither covers `rm -r`.
  'rm -rf *',
  'rm -fr *',
  'rm -r *',
  'rm -R *',
  // Machine state.
  'shutdown*',
  'reboot*',
  'poweroff*',
  'halt*',
  'init 0',
  'init 6',
  // History-destroying and fork bomb.
  'history -c',
  ':(){ :|:& };:*',
]

export const WIN32_BLACKLIST: string[] = [
  'del /s /q *',
  'del /q /s *',
  'rd /s /q *',
  'rd /q /s *',
  'rmdir /s /q *',
  'rmdir /q /s *',
  'Remove-Item -Recurse*',
  'format *',
  'diskpart*',
  'reg delete*',
  'certutil -urlcache*',
  'vssadmin delete shadows*',
  'shutdown *',
]

/**
 * The default blacklist for a shell family.
 *
 * POSIX rules are included in the Windows list too: `/bin/sh` is often present on a
 * developer's Windows box (Git Bash), and `rm -rf *` typed there is exactly as
 * destructive. The reverse is not true — `del`/`rd`/`diskpart` stay out of the POSIX
 * list, where those are ordinary words a filename might contain.
 */
export const DEFAULT_BLACKLIST: string[] = [...POSIX_BLACKLIST, ...WIN32_BLACKLIST]

export function defaultBlacklistFor(flavor: ShellFlavor | string): string[] {
  return shellFlavorOf(flavor) === 'posix' ? [...POSIX_BLACKLIST] : DEFAULT_BLACKLIST
}

/**
 * Glob match over a whole command line.
 *
 * Case sensitivity follows the shell, not convenience: Windows treats a command name
 * as case-insensitive, so folding there is correct. On POSIX it is not — `RM -RF /`
 * is a *different* word from `rm -rf /`, and folding would only ever widen the net in
 * the direction of blocking things the shell would have rejected anyway. Matching the
 * way the shell matches is what keeps the list honest.
 */
export function matchShellGlob(
  pattern: string,
  command: string,
  flavor: ShellFlavor | string = process.platform === 'win32' ? 'pwsh' : 'posix',
): boolean {
  const p = pattern.trim()
  if (!p) return false
  const escaped = p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
  const flags = shellFlavorOf(flavor) === 'pwsh' ? 'i' : ''
  return new RegExp(`^${escaped}$`, flags).test(command.trim())
}

/** Which family's destructive shapes apply. 'win32' keeps the POSIX shapes too (Git Bash). */
export type ShellPolicyFamily = 'win32' | 'posix'

/**
 * The rule family follows the HOST, not the selected shell: on Windows, cmd.exe and Git
 * Bash both run `del`/`rd`/`Remove-Item`, and their flavor is 'posix' only because that is
 * how glob matching spells case sensitivity. Deriving the family from it silently dropped
 * every Windows verb whenever /config switched the shell away from pwsh.
 */
function defaultShellPolicyFamily(): ShellPolicyFamily {
  return process.platform === 'win32' ? 'win32' : 'posix'
}

/** Verbs that remove recursively — `rm` is Remove-Item's alias in pwsh, rm itself in POSIX. */
const RECURSIVE_REMOVE_VERBS_WIN32 = new Set([
  'remove-item',
  'ri',
  'rm',
  'rmdir',
  'rd',
  'del',
  'erase',
])
const RECURSIVE_REMOVE_VERBS_POSIX = new Set(['rm', 'rmdir'])

/** Disk-reformatting cmdlets: a whole-line glob can only spell them one abbreviation at a time. */
const DISK_VERBS = new Set([
  'format',
  'format-volume',
  'clear-disk',
  'initialize-disk',
  'remove-partition',
])

/** Taking ownership of files moves the permission boundary; never implicit. */
const OWNERSHIP_VERBS = new Set(['takeown'])

/** A shell wrapped around the command: `cmd /c …`, `pwsh -Command …`, `bash -c …`. */
const SHELL_WRAPPERS = new Set(['cmd', 'pwsh', 'powershell', 'bash', 'sh', 'zsh'])

/** POSIX shell single-letter options: what makes `-lc` / `-ec` a `-c` (and `-ConfigurationName` not). */
const POSIX_SHORT_FLAGS = new Set([
  'c',
  'e',
  'i',
  'l',
  's',
  'x',
  'u',
  'a',
  'f',
  'd',
  'h',
  'm',
  'n',
  'o',
  'p',
  'r',
  't',
  'v',
])

export interface BuiltinShellRule {
  rule: string
  reason: string
}

/** Split on unquoted `;` `&&` `||` `|` `&` and newlines — the tail of `cd x && del /s /q *` counts too. */
export function splitShellSegments(command: string): string[] {
  // cmd.exe treats `'` as an ordinary path character (`C:\Users\O'Brien`); only pwsh/POSIX
  // quote with it. A lone `'` (odd count) cannot be a pair — keeping it open would swallow
  // the rest of the line and hide the `&& del /s /q *` behind it, which cmd really runs.
  const apostropheIsLiteral = (command.match(/'/g)?.length ?? 0) % 2 === 1
  const parts: string[] = []
  let buf = ''
  let quote: '"' | "'" | null = null
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]
    if (quote) {
      buf += ch
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || (ch === "'" && !apostropheIsLiteral)) {
      quote = ch
      buf += ch
      continue
    }
    if (ch === ';' || ch === '\n' || ch === '\r') {
      parts.push(buf)
      buf = ''
      continue
    }
    if (ch === '&' || ch === '|') {
      parts.push(buf)
      buf = ''
      if (command[i + 1] === ch) i++
      continue
    }
    buf += ch
  }
  parts.push(buf)
  return parts.map((s) => s.trim()).filter(Boolean)
}

/** Whitespace inside quotes does not split; quotes stay on the token and come off for naming. */
function tokenizeSegment(segment: string): string[] {
  return segment.match(/"[^"]*"|'[^']*'|\S+/g) ?? []
}

function bareCommandName(token: string): string {
  let t = token.trim()
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    t = t.slice(1, -1)
  }
  t = t.replace(/^.*[\\/]/, '')
  return t.toLowerCase().replace(/\.exe$/, '')
}

/** The argument that introduces the wrapped script: cmd's /c /k, pwsh's -Command/-c, POSIX's -c. */
function isWrapperMarker(token: string, wrapper: string): boolean {
  const p = token.toLowerCase()
  if (p === '/c' || p === '/k' || p === '/command' || p === '-command' || p === '--command') {
    return true
  }
  if (wrapper === 'bash' || wrapper === 'sh' || wrapper === 'zsh') {
    // -c / -lc / -ec / -ic …: only letters from the POSIX short-option set, so that
    // `-ConfigurationName` (a long option) is not mistaken for a script marker.
    return (
      /^-[a-z]+$/.test(p) &&
      p.includes('c') &&
      Array.from(p.slice(1)).every((ch) => POSIX_SHORT_FLAGS.has(ch))
    )
  }
  // pwsh/powershell's -c abbreviates -Command.
  return p === '-c'
}

/**
 * Strip one layer of shell wrapper (`cmd /c del /s /q x`, `pwsh -Command "Remove-Item -Recurse x"`)
 * and hand back the wrapped command **as text**. Text rather than tokens: it may still hold
 * `;` / `&&`, and only splitting it again reveals the real verb in
 * `-Command "cd x; Remove-Item -Recurse C:\tmp"`.
 */
function unwrapShellCall(tokens: string[]): string | null {
  const first = tokens[0]
  if (!first) return null
  const wrapper = bareCommandName(first)
  if (!SHELL_WRAPPERS.has(wrapper)) return null
  const marker = tokens.findIndex((t, i) => i > 0 && isWrapperMarker(t, wrapper))
  if (marker < 0) return null
  let inner = tokens.slice(marker + 1).join(' ')
  if (
    (inner.startsWith('"') && inner.endsWith('"')) ||
    (inner.startsWith("'") && inner.endsWith("'"))
  ) {
    inner = inner.slice(1, -1)
  }
  return inner
}

function hasRecursiveFlag(tokens: string[], verb: string, family: ShellPolicyFamily): boolean {
  // rm/rmdir are read with POSIX spelling on every platform: Git Bash on Windows runs them too.
  const posixSpelling = verb === 'rm' || verb === 'rmdir'
  for (const token of tokens.slice(1)) {
    const p = token.toLowerCase()
    if (posixSpelling && (p === '--recursive' || (/^-[a-z]+$/.test(p) && p.includes('r')))) {
      return true
    }
    if (family !== 'win32') continue
    // cmd's del/rd: /s is recursion.
    if (p === '/s') return true
    if (!p.startsWith('-')) continue
    // PowerShell parameter prefixes: -r / -re / -rec … -recurse, optionally with :$true.
    const name = p.slice(1).split(':')[0]
    if (name && 'recurse'.startsWith(name)) return true
  }
  return false
}

/** Only the FIRST word of a segment is judged — `git rm -r --cached .` is allowed because `git` is the verb. */
function matchVerb(tokens: string[], family: ShellPolicyFamily): BuiltinShellRule | null {
  const first = tokens[0]
  if (!first) return null
  const verb = bareCommandName(first)
  const removeVerbs =
    family === 'win32' ? RECURSIVE_REMOVE_VERBS_WIN32 : RECURSIVE_REMOVE_VERBS_POSIX
  if (removeVerbs.has(verb) && hasRecursiveFlag(tokens, verb, family)) {
    return {
      rule: 'builtin:recursive-remove',
      reason: 'recursive removal (del /s, rd /s, Remove-Item -Recurse …) needs approval',
    }
  }
  if (family === 'win32' && DISK_VERBS.has(verb)) {
    return {
      rule: 'builtin:disk-destructive',
      reason: 'formatting or repartitioning a disk needs approval',
    }
  }
  if (family === 'win32' && OWNERSHIP_VERBS.has(verb)) {
    return { rule: 'builtin:takeown', reason: 'taking ownership of files needs approval' }
  }
  return null
}

/** Two layers is already more than a model writes; past that, judge the tokens as they are. */
const MAX_WRAPPER_DEPTH = 2

function matchSegments(
  segments: string[],
  family: ShellPolicyFamily,
  depth: number,
): BuiltinShellRule | null {
  for (const segment of segments) {
    const tokens = tokenizeSegment(segment)
    const inner = depth < MAX_WRAPPER_DEPTH ? unwrapShellCall(tokens) : null
    if (inner !== null) {
      // The wrapped script is itself a command line: split it again, or
      // `… -Command "cd x; del /s /q *"` is judged by its first word (`cd`) alone.
      const hit = matchSegments(splitShellSegments(inner), family, depth + 1)
      if (hit) return hit
      continue
    }
    const hit = matchVerb(tokens, family)
    if (hit) return hit
  }
  return null
}

/**
 * The destructive shapes a whole-line glob cannot express.
 *
 * Only the FIRST word of each segment is judged — `git rm -r --cached .` and
 * `echo del /s /q x` must stay allowed, and they do because `git`/`echo` is the verb.
 * The flag may sit anywhere (`Remove-Item x -Recurse`, `del /f /s /q x`), which is
 * exactly what the glob list could not say.
 *
 * `family` is the HOST family, not the shell flavor: see defaultShellPolicyFamily().
 */
export function matchBuiltinDestructiveRule(
  command: string,
  family: ShellPolicyFamily = defaultShellPolicyFamily(),
): BuiltinShellRule | null {
  return matchSegments(splitShellSegments(command), family, 0)
}

/**
 * 1) blacklist hit → reject (may be HITL-approvable with bypassBlacklist);
 * 2) built-in destructive shape → same (the spellings the glob list cannot name);
 * 3) whitelist set & miss → reject; 4) allow.
 */
export function evaluateShellPolicy(
  command: string,
  policy: ShellPolicyInput,
  opts?: {
    bypassBlacklist?: boolean
    flavor?: ShellFlavor | string
    /** Rule family for the builtin layer; defaults to the host, never to the flavor. */
    family?: ShellPolicyFamily
  },
): ShellPolicyDecision {
  const cmd = command.trim()
  if (!cmd) return { ok: false, kind: 'empty', reason: 'command is empty' }

  if (!opts?.bypassBlacklist) {
    for (const rule of policy.blacklist) {
      if (matchShellGlob(rule, cmd, opts?.flavor)) {
        return {
          ok: false,
          kind: 'blacklist',
          matchedRule: rule,
          reason: `command blocked by blacklist: ${rule}`,
        }
      }
    }
    const builtin = matchBuiltinDestructiveRule(cmd, opts?.family ?? defaultShellPolicyFamily())
    if (builtin) {
      return {
        ok: false,
        kind: 'blacklist',
        matchedRule: builtin.rule,
        reason: `command blocked by blacklist: ${builtin.rule} (${builtin.reason})`,
      }
    }
  }

  const whitelist = policy.whitelist.map((r) => r.trim()).filter(Boolean)
  if (whitelist.length > 0) {
    const hit = whitelist.some((rule) => matchShellGlob(rule, cmd, opts?.flavor))
    if (!hit) return { ok: false, kind: 'whitelist', reason: 'command not in whitelist' }
  }
  return { ok: true }
}
