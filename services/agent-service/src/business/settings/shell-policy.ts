/** Shell 命令硬编码系统禁删检查 + 可选白名单（纯函数，便于单测）。 */
import { layerLogger } from '../../shared/logger'
import { matchForbiddenSystemDeleteVerb } from './shell-forbidden'

const log = layerLogger('shell-policy', 'sys', 'basic')

export interface ShellPolicyInput {
  whitelist: string[]
  blacklist: string[]
}

export type ShellPolicyDecision =
  | { ok: true }
  | {
      ok: false
      kind: 'empty' | 'forbidden' | 'blacklist' | 'whitelist'
      reason: string
      matchedRule?: string
    }

/** shell_exec → AgentRunner：黑名单命中、需 HITL 审批的结构化标记。 */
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

/** 简单 glob：`*` → 任意字符；大小写不敏感；整行匹配。 */
export function matchShellGlob(pattern: string, command: string): boolean {
  const p = pattern.trim()
  if (!p) return false
  const escaped = p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
  return new RegExp(`^${escaped}$`, 'i').test(command.trim())
}

/**
 * 哪一族 shell 的破坏性规则生效。'win32' 同时包含 POSIX 规则：Git Bash 常在这台机器上，
 * `rm -rf *` 在那里一样致命。
 */
export type ShellPolicyFamily = 'win32' | 'posix'

/** 包在命令外面的 shell 的说明符：`cmd /c …`、`pwsh -Command …`、`bash -c …`。 */
const SHELL_WRAPPERS = new Set(['cmd', 'pwsh', 'powershell', 'bash', 'sh', 'zsh'])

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

/** POSIX shell 的单字母短参数：用来认 `-lc` / `-ec` 这类合并写法（`-ConfigurationName` 不在其中）。 */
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

/** 按未加引号的 `;` `&&` `||` `|` `&` 与换行切段：`cd x && del /s /q *` 的后半段也要看。 */
export function splitShellSegments(command: string): string[] {
  // cmd.exe 把 `'` 当普通路径字符（`C:\Users\O'Brien`），只有 pwsh/POSIX 才拿它当引号。
  // 落单的 `'`（总数为奇数）不可能成对；仍按开引号处理会把整行吞成一段，
  // 后面的 `&& del /s /q *` 就永远看不到。按字面字符处理才是 cmd 的真实语义。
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

/** 引号内的空白不切词；引号保留在 token 上，取名时再剥。 */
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

/** 包装后面接脚本的那个参数：cmd 的 /c、/k，pwsh 的 -Command/-c，POSIX 的 -c 及合并短参数。 */
function isWrapperMarker(token: string, wrapper: string): boolean {
  const p = token.toLowerCase()
  if (p === '/c' || p === '/k' || p === '/command' || p === '-command' || p === '--command') {
    return true
  }
  if (wrapper === 'bash' || wrapper === 'sh' || wrapper === 'zsh') {
    // -c / -lc / -ec / -ic …：只认 POSIX 短参数集合里的字母，-ConfigurationName 这类长参数不算。
    return (
      /^-[a-z]+$/.test(p) &&
      p.includes('c') &&
      Array.from(p.slice(1)).every((ch) => POSIX_SHORT_FLAGS.has(ch))
    )
  }
  // pwsh/powershell 的 -c 是 -Command 的缩写。
  return p === '-c'
}

/**
 * 剥掉一层 shell 包装：`cmd /c del /s /q x`、`pwsh -Command "Remove-Item -Recurse x"`，
 * 返回里面那段命令**原文**。返回原文而不是 token：里面可能还套着 `;` / `&&`，
 * 必须重新切段才能看到真正的动词（`-Command "cd x; Remove-Item -Recurse C:\tmp"`）。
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

function stripSimplePrefixes(tokens: string[]): string[] {
  let rest = tokens
  for (let i = 0; i < 8 && rest.length > 0; i++) {
    const first = rest[0]!
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(first)) {
      rest = rest.slice(1)
      continue
    }
    const name = bareCommandName(first)
    if (!INVOCATION_PREFIXES.has(name)) break
    rest = rest.slice(1)
    while (rest.length > 0 && rest[0]!.startsWith('-')) {
      const opt = rest[0]!
      rest = rest.slice(1)
      if (opt === '--') break
    }
  }
  return rest
}

/** 仅匹配硬编码禁止的系统根目录/系统关键位置删除命令。 */
function matchVerb(tokens: string[], family: ShellPolicyFamily): BuiltinShellRule | null {
  const first = tokens[0]
  if (!first) return null
  const verb = bareCommandName(first)
  return matchForbiddenSystemDeleteVerb(tokens, verb, family)
}

/** 最多剥几层包装：再往外套就不是模型会写出的东西了。 */
const MAX_WRAPPER_DEPTH = 2

function matchSegments(
  segments: string[],
  family: ShellPolicyFamily,
  depth: number,
): BuiltinShellRule | null {
  for (const segment of segments) {
    const tokens = stripSimplePrefixes(tokenizeSegment(segment))
    if (tokens.length === 0) continue
    const inner = depth < MAX_WRAPPER_DEPTH ? unwrapShellCall(tokens) : null
    if (inner !== null) {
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
 * 内置硬编码禁止规则：只禁止删除系统根目录与系统关键位置，不再限制普通命令。
 */
export function matchBuiltinDestructiveRule(
  command: string,
  family: ShellPolicyFamily = process.platform === 'win32' ? 'win32' : 'posix',
): BuiltinShellRule | null {
  return matchSegments(splitShellSegments(command), family, 0)
}

/**
 * 1) 硬编码禁止删除系统根目录/系统关键位置 → 直接拒绝（`kind: 'forbidden'`，不弹 HITL、不可越权）
 * 2) 白名单非空且未命中 → 拒绝
 * 3) 否则直接放行（不再通过 HITL/黑名单限制命令执行）
 */
export function evaluateShellPolicy(
  command: string,
  policy: ShellPolicyInput,
  opts?: { bypassBlacklist?: boolean; family?: ShellPolicyFamily },
): ShellPolicyDecision {
  const cmd = command.trim()
  if (!cmd) return { ok: false, kind: 'empty', reason: 'command is empty' }

  const forbidden = matchBuiltinDestructiveRule(
    cmd,
    opts?.family ?? (process.platform === 'win32' ? 'win32' : 'posix'),
  )
  if (forbidden) {
    log.warn(
      { matchedRule: forbidden.rule, event: 'shell_policy.blocked' },
      'shell command blocked by forbidden system-delete rule',
    )
    return {
      ok: false,
      kind: 'forbidden',
      matchedRule: forbidden.rule,
      reason: forbidden.reason,
    }
  }

  const whitelist = policy.whitelist.map((r) => r.trim()).filter(Boolean)
  if (whitelist.length > 0) {
    const hit = whitelist.some((rule) => matchShellGlob(rule, cmd))
    if (!hit) {
      log.warn({ event: 'shell_policy.not_whitelisted' }, 'shell command not allowed by whitelist')
      return { ok: false, kind: 'whitelist', reason: 'command not allowed by whitelist' }
    }
  }

  return { ok: true }
}

/** 默认黑名单置空：仅靠硬编码系统根目录/关键位置禁删规则保护，不再用 HITL 拦截普通命令。 */
export const DEFAULT_SHELL_BLACKLIST: string[] = []
