/** Shell 命令黑白名单匹配（纯函数，便于单测）。 */
import { layerLogger } from '../../shared/logger'

const log = layerLogger('shell-policy', 'sys', 'basic')

export interface ShellPolicyInput {
  whitelist: string[]
  blacklist: string[]
}

export type ShellPolicyDecision =
  | { ok: true }
  | { ok: false; kind: 'empty' | 'blacklist' | 'whitelist'; reason: string; matchedRule?: string }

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

/** 递归删除的动名词（`rm` 在 pwsh 里是 Remove-Item 的别名，在 POSIX 里是 rm 本身）。 */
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

/** 磁盘格式化/分区类 cmdlet（glob 只能按首词写死拼写，这类要按词首判）。 */
const DISK_VERBS = new Set([
  'format',
  'format-volume',
  'clear-disk',
  'initialize-disk',
  'remove-partition',
])

/** 夺取文件/目录所有权，等同破坏权限边界。 */
const OWNERSHIP_VERBS = new Set(['takeown'])

/** 包在命令外面的 shell 的说明符：`cmd /c …`、`pwsh -Command …`、`bash -c …`。 */
const SHELL_WRAPPERS = new Set(['cmd', 'pwsh', 'powershell', 'bash', 'sh', 'zsh'])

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

function hasRecursiveFlag(tokens: string[], verb: string, family: ShellPolicyFamily): boolean {
  // rm/rmdir 在任何平台上都按 POSIX 拼写认（Windows 上的 Git Bash 也是 rm）。
  const posixSpelling = verb === 'rm' || verb === 'rmdir'
  for (const token of tokens.slice(1)) {
    const p = token.toLowerCase()
    if (posixSpelling && (p === '--recursive' || (/^-[a-z]+$/.test(p) && p.includes('r')))) {
      return true
    }
    if (family !== 'win32') continue
    // cmd 的 del/rd：/s 就是递归。
    if (p === '/s') return true
    if (!p.startsWith('-')) continue
    // PowerShell 参数前缀缩写：-r / -re / -rec … -recurse，可带 :$true。
    const name = p.slice(1).split(':')[0]
    if (name && 'recurse'.startsWith(name)) return true
  }
  return false
}

/** 只看这一段命令的**第一个词**：`git rm -r --cached .`、`echo del /s /q x` 正因动词不是它们才放行。 */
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

/** 最多剥几层包装：再往外套就不是模型会写出的东西了。 */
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
      // 包装里的脚本还是整段命令：再切一次段，否则 `… -Command "cd x; del /s /q *"`
      // 只看得到第一个词 `cd`，后面那条递归删除就漏了。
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
 * 内置破坏性规则：整行 glob 表达不了「参数在任意位置」和 PowerShell 参数缩写，
 * 所以另有一层按每段命令的**第一个词**判定的结构规则。
 *
 * 只认词首，不扫全串：`git rm -r --cached .`、`echo del /s /q x` 都不该被拦。
 */
export function matchBuiltinDestructiveRule(
  command: string,
  family: ShellPolicyFamily = process.platform === 'win32' ? 'win32' : 'posix',
): BuiltinShellRule | null {
  return matchSegments(splitShellSegments(command), family, 0)
}

/**
 * 方案 C：
 * 1) 命中黑名单 → 拒绝（可走 HITL 越权审批）
 * 2) 内置破坏性规则命中 → 同上（glob 表达不了的那些拼写）
 * 3) 白名单非空且未命中 → 拒绝
 * 4) 否则放行
 *
 * bypassBlacklist：用户已通过 HITL 批准本条命令时跳过黑名单（仍受白名单约束）。
 */
export function evaluateShellPolicy(
  command: string,
  policy: ShellPolicyInput,
  opts?: { bypassBlacklist?: boolean; family?: ShellPolicyFamily },
): ShellPolicyDecision {
  const cmd = command.trim()
  if (!cmd) return { ok: false, kind: 'empty', reason: 'command is empty' }

  if (!opts?.bypassBlacklist) {
    for (const rule of policy.blacklist) {
      if (matchShellGlob(rule, cmd)) {
        log.warn(
          { matchedRule: rule, event: 'shell_policy.blocked' },
          'shell command blocked by blacklist',
        )
        return {
          ok: false,
          kind: 'blacklist',
          matchedRule: rule,
          reason: `command blocked by blacklist: ${rule}`,
        }
      }
    }
    const builtin = matchBuiltinDestructiveRule(
      cmd,
      opts?.family ?? (process.platform === 'win32' ? 'win32' : 'posix'),
    )
    if (builtin) {
      log.warn(
        { matchedRule: builtin.rule, event: 'shell_policy.blocked' },
        'shell command blocked by built-in rule',
      )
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
    const hit = whitelist.some((rule) => matchShellGlob(rule, cmd))
    if (!hit) {
      log.warn({ event: 'shell_policy.not_whitelisted' }, 'shell command not allowed by whitelist')
      return { ok: false, kind: 'whitelist', reason: 'command not allowed by whitelist' }
    }
  }

  return { ok: true }
}

const isWin = process.platform === 'win32'

/**
 * Windows（cmd/pwsh）破坏性命令：盘符格式化、磁盘分区、递归删除、注册表删除。
 * 仅 win32 追加——`del`/`rd`/`format` 在 POSIX 可能只是普通命令名，避免 Linux 误伤。
 */
const WIN32_SHELL_BLACKLIST: string[] = [
  'format *',
  'diskpart*',
  'del /s /q *',
  'del /q /s *',
  'rd /s /q *',
  'rd /q /s *',
  'rmdir /s /q *',
  'rmdir /q /s *',
  'Remove-Item -Recurse *',
  'reg delete *',
]

export const DEFAULT_SHELL_BLACKLIST: string[] = [
  // POSIX 破坏性/提权（win32 下 `sudo`/`mkfs`/`dd` 语义不存在，保留无害）
  'sudo *',
  'sudo',
  'doas *',
  'doas',
  'rm -rf *',
  'rm -fr *',
  'rm -r *',
  'rm -R *',
  'mkfs*',
  'dd if=*',
  // `dd of=` 与 `dd if=` 是两种写法：只拦 if= 会放过 `dd of=/dev/sda if=/dev/zero`。
  'dd of=*',
  'shutdown*',
  'reboot*',
  'poweroff*',
  'halt*',
  'init 0',
  'init 6',
  'history -c',
  ':(){ :|:& };:*',
  // Windows 破坏性（仅本平台追加）
  ...(isWin ? WIN32_SHELL_BLACKLIST : []),
]
