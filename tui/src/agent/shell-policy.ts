// agent/shell-policy.ts — whitelist/blacklist matcher for shell::exec (pure).
import { shellFlavorOf, type ShellFlavor } from './shell-target.js'
import { decodePwshEncodedCommand, findPwshEncodedCommand } from './shell-policy-pwsh.js'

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

/**
 * Commands that run another command after themselves.
 *
 * Each one is a way to hide the real verb from a matcher that only looks at the
 * first token: `env FOO=1 rm -rf x`, `sudo -u root rm -rf x`, `nohup nice rm -rf x`.
 */
const INVOCATION_PREFIXES = new Set([
  'env',
  'sudo',
  'doas',
  'command',
  'nohup',
  'time',
  'nice',
  'exec',
  'timeout',
  'setsid',
  'stdbuf',
  'ionice',
  'taskset',
])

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

/** Backslash escape that the shell consumes inside double quotes (POSIX + pwsh). */
function isDoubleQuoteEscape(next: string): boolean {
  return next === '"' || next === '\\' || next === '$' || next === '`'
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
    const ch = command[i]!
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < command.length) {
        const next = command[i + 1]!
        if (isDoubleQuoteEscape(next)) {
          buf += ch + next
          i++
          continue
        }
      }
      if (ch === '`' && quote === '"' && i + 1 < command.length) {
        // PowerShell backtick escapes the next character inside double quotes.
        buf += ch + command[i + 1]!
        i++
        continue
      }
      buf += ch
      if (ch === quote) quote = null
      continue
    }
    if (ch === '\\' && i + 1 < command.length) {
      const next = command[i + 1]!
      if (next === '"' || next === "'" || next === '\\') {
        buf += ch + next
        i++
        continue
      }
      // Any other backslash is literal; the next character is parsed normally.
      buf += ch
      continue
    }
    if (ch === '`' && i + 1 < command.length) {
      // PowerShell escape: the next character is literal, not a separator.
      buf += ch + command[i + 1]!
      i++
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
  const tokens: string[] = []
  let buf = ''
  let quote: '"' | "'" | null = null
  let started = false
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i]!
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < segment.length) {
        const next = segment[i + 1]!
        if (isDoubleQuoteEscape(next)) {
          buf += ch + next
          i++
          started = true
          continue
        }
      }
      if (ch === '`' && quote === '"' && i + 1 < segment.length) {
        buf += ch + segment[i + 1]!
        i++
        started = true
        continue
      }
      buf += ch
      started = true
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      buf += ch
      started = true
      continue
    }
    if (ch === '\\' && i + 1 < segment.length) {
      buf += ch + segment[i + 1]!
      i++
      started = true
      continue
    }
    if (ch === '`' && i + 1 < segment.length) {
      buf += ch + segment[i + 1]!
      i++
      started = true
      continue
    }
    if (/\s/.test(ch)) {
      if (started) {
        tokens.push(buf)
        buf = ''
        started = false
      }
      continue
    }
    buf += ch
    started = true
  }
  if (started) tokens.push(buf)
  return tokens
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

function extractInnerScript(tokens: string[], marker: number): string {
  let inner = tokens.slice(marker + 1).join(' ')
  if (
    (inner.startsWith('"') && inner.endsWith('"')) ||
    (inner.startsWith("'") && inner.endsWith("'"))
  ) {
    inner = inner.slice(1, -1)
  }
  return inner
}

type UnwrappedCall = { kind: 'script'; text: string } | { kind: 'rule'; rule: BuiltinShellRule }

/**
 * Strip one layer of shell wrapper (`cmd /c del /s /q x`, `pwsh -Command "Remove-Item -Recurse x"`)
 * and hand back the wrapped command **as text**. Text rather than tokens: it may still hold
 * `;` / `&&`, and only splitting it again reveals the real verb in
 * `-Command "cd x; Remove-Item -Recurse C:\tmp"`.
 */
function unwrapShellCall(tokens: string[]): UnwrappedCall | null {
  const first = tokens[0]
  if (!first) return null
  const wrapper = bareCommandName(first)
  if (!SHELL_WRAPPERS.has(wrapper)) return null
  const marker = tokens.findIndex((t, i) => i > 0 && isWrapperMarker(t, wrapper))
  if (wrapper === 'pwsh' || wrapper === 'powershell') {
    const encoded = findPwshEncodedCommand(tokens, marker)
    if (encoded.found) {
      if (encoded.malformed || !encoded.value) {
        return {
          kind: 'rule',
          rule: {
            rule: 'builtin:encoded-command',
            reason: 'PowerShell encoded command needs approval (missing or malformed argument)',
          },
        }
      }
      const decoded = decodePwshEncodedCommand(encoded.value)
      if (decoded === null) {
        return {
          kind: 'rule',
          rule: {
            rule: 'builtin:encoded-command',
            reason: 'PowerShell encoded command could not be decoded and needs approval',
          },
        }
      }
      return { kind: 'script', text: decoded }
    }
  }
  if (marker < 0) return null
  return { kind: 'script', text: extractInnerScript(tokens, marker) }
}

/** Skip `--flag`, `--flag value` pairs recognized by the caller. */
function skipOptions(list: string[], valueOptions: Set<string> = new Set()): string[] {
  let rest = list
  while (rest.length > 0) {
    const token = rest[0]!
    if (token === '--') return rest.slice(1)
    if (token === '-' || !token.startsWith('-')) break
    const name = token.toLowerCase().split('=')[0]!
    rest = rest.slice(1)
    if (!token.includes('=') && valueOptions.has(name) && rest.length > 0) {
      if (!rest[0]!.startsWith('-')) rest = rest.slice(1)
    }
  }
  return rest
}

const SUDO_VALUE_OPTIONS = new Set([
  '-u',
  '-g',
  '-h',
  '-p',
  '-c',
  '-d',
  '-r',
  '-t',
  '-u',
  '-c',
  '-a',
  '-c',
])
const EXEC_VALUE_OPTIONS = new Set(['-a'])

/**
 * Strip invocation prefixes (`env VAR=1`, `sudo -u root`, `nohup`, `time`, `nice`, …)
 * so the real verb is judged instead of the wrapper. Returns the remaining tokens.
 */
function stripInvocationPrefixes(tokens: string[]): string[] {
  let rest = tokens
  for (let guard = 0; guard < 10 && rest.length > 0; guard++) {
    const first = rest[0]!
    // Standalone POSIX assignment prefix: `FOO=1 rm -rf x` still runs rm.
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(first)) {
      rest = rest.slice(1)
      continue
    }
    if (first === '&' || first === '@' || first === '.' || first === '(' || first === '{') {
      rest = rest.slice(1)
      continue
    }
    // Grouping glued to the command: `(rm -rf x)`, `@(Remove-Item -Recurse x)`.
    const ungrouped = first.replace(/^@?[({]+/, '')
    if (ungrouped !== first) {
      rest = ungrouped ? [ungrouped, ...rest.slice(1)] : rest.slice(1)
      continue
    }
    const name = bareCommandName(first)
    if (!INVOCATION_PREFIXES.has(name)) break
    rest = rest.slice(1)
    if (name === 'sudo' || name === 'doas') {
      rest = skipOptions(rest, SUDO_VALUE_OPTIONS)
    } else if (name === 'env') {
      const expandSplit = (script: string): string[] => {
        const unwrapped =
          (script.startsWith('"') && script.endsWith('"')) ||
          (script.startsWith("'") && script.endsWith("'"))
            ? script.slice(1, -1)
            : script
        return splitShellSegments(unwrapped).flatMap((seg) => tokenizeSegment(seg))
      }
      while (rest.length > 0) {
        const token = rest[0]!
        if (token === '--') {
          rest = rest.slice(1)
          break
        }
        if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) {
          rest = rest.slice(1)
          continue
        }
        if (token.startsWith('-')) {
          const opt = token.toLowerCase()
          rest = rest.slice(1)
          if ((opt === '-u' || opt === '-c') && rest.length > 0) {
            rest = rest.slice(1)
            continue
          }
          if (opt === '-s' || opt === '--split-string') {
            if (rest.length > 0) {
              rest = [...expandSplit(rest[0]!), ...rest.slice(1)]
            }
            break
          }
          if (opt.startsWith('--split-string=')) {
            rest = [...expandSplit(token.slice('--split-string='.length)), ...rest]
            break
          }
          if (token.length > 2 && opt.startsWith('-s')) {
            rest = [...expandSplit(token.slice(2)), ...rest]
            break
          }
          continue
        }
        break
      }
    } else if (name === 'nice') {
      if (rest[0] === '-n' && rest.length > 1) rest = rest.slice(2)
      else if (rest.length > 0 && /^-\d+$/.test(rest[0]!)) rest = rest.slice(1)
      else rest = skipOptions(rest, new Set(['-n']))
      if (rest.length > 0 && /^\d+$/.test(rest[0]!)) rest = rest.slice(1)
    } else if (name === 'time') {
      rest = skipOptions(rest)
    } else if (name === 'command') {
      rest = skipOptions(rest)
    } else if (name === 'exec') {
      rest = skipOptions(rest, EXEC_VALUE_OPTIONS)
    } else if (name === 'nohup' || name === 'setsid') {
      if (rest[0] === '--') rest = rest.slice(1)
    } else if (name === 'timeout') {
      rest = skipOptions(rest, new Set(['-k', '-s']))
      if (rest.length > 0 && !rest[0]!.startsWith('-')) rest = rest.slice(1) // duration
    } else if (name === 'stdbuf') {
      rest = skipOptions(rest, new Set(['-i', '-o', '-e']))
    } else if (name === 'ionice') {
      rest = skipOptions(rest, new Set(['-c', '-n', '-p', '-P', '-u']))
    } else if (name === 'taskset') {
      rest = skipOptions(rest)
      if (rest.length > 0 && !rest[0]!.startsWith('-')) rest = rest.slice(1) // mask/list
    }
  }
  return rest
}

/** Extract `$(...)` and backtick command substitutions so their bodies are judged too. */
function extractSubstitutions(text: string): string[] {
  const out: string[] = []
  let i = 0
  while (i < text.length) {
    const ch = text[i]!
    if (ch === "'") {
      i++
      while (i < text.length) {
        if (text[i] === "'") {
          if (text[i + 1] === "'") {
            i += 2
            continue
          }
          i++
          break
        }
        i++
      }
      continue
    }
    if (ch === '\\' && i + 1 < text.length) {
      i += 2
      continue
    }
    if (ch === '$' && text[i + 1] === '(') {
      let depth = 1
      let j = i + 2
      let quote: '"' | "'" | null = null
      while (j < text.length && depth > 0) {
        const c = text[j]!
        if (quote) {
          if (quote === '"' && c === '\\' && j + 1 < text.length) {
            j += 2
            continue
          }
          if (c === quote) quote = null
          j++
          continue
        }
        if (c === '"' || c === "'") {
          quote = c
          j++
          continue
        }
        if (c === '\\' && j + 1 < text.length) {
          j += 2
          continue
        }
        if (c === '(') depth++
        else if (c === ')') depth--
        if (depth === 0) break
        j++
      }
      if (depth === 0) {
        out.push(text.slice(i + 2, j))
        i = j + 1
        continue
      }
    }
    if (ch === '`') {
      const end = text.indexOf('`', i + 1)
      if (end > i + 1) {
        out.push(text.slice(i + 1, end))
        i = end + 1
        continue
      }
      i++
      continue
    }
    i++
  }
  return out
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
    // cmd's del/rd: /s is recursion (alone or in a combined `/s/q` switch).
    if (p.startsWith('/')) {
      if (p.slice(1).split('/').includes('s')) return true
      continue
    }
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
    if (depth < MAX_WRAPPER_DEPTH) {
      for (const sub of extractSubstitutions(segment)) {
        const hit = matchSegments(splitShellSegments(sub), family, depth + 1)
        if (hit) return hit
      }
    }
    const tokens = stripInvocationPrefixes(tokenizeSegment(segment))
    if (tokens.length === 0) continue
    const inner = depth < MAX_WRAPPER_DEPTH ? unwrapShellCall(tokens) : null
    if (inner !== null) {
      if (inner.kind === 'rule') return inner.rule
      // The wrapped script is itself a command line: split it again, or
      // `… -Command "cd x; del /s /q *"` is judged by its first word (`cd`) alone.
      const hit = matchSegments(splitShellSegments(inner.text), family, depth + 1)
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
