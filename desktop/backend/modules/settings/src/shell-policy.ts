/** Shell 命令黑白名单匹配（纯函数，便于单测）。 */
import { layerLogger } from '@desktop/shared/logger'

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
 * 方案 C：
 * 1) 命中黑名单 → 拒绝（可走 HITL 越权审批）
 * 2) 白名单非空且未命中 → 拒绝
 * 3) 否则放行
 *
 * bypassBlacklist：用户已通过 HITL 批准本条命令时跳过黑名单（仍受白名单约束）。
 */
export function evaluateShellPolicy(
  command: string,
  policy: ShellPolicyInput,
  opts?: { bypassBlacklist?: boolean },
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
