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

/** 1) blacklist hit → reject (may be HITL-approvable with bypassBlacklist); 2) whitelist set & miss → reject; 3) allow. */
export function evaluateShellPolicy(
  command: string,
  policy: ShellPolicyInput,
  opts?: { bypassBlacklist?: boolean; flavor?: ShellFlavor | string },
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
  }

  const whitelist = policy.whitelist.map((r) => r.trim()).filter(Boolean)
  if (whitelist.length > 0) {
    const hit = whitelist.some((rule) => matchShellGlob(rule, cmd, opts?.flavor))
    if (!hit) return { ok: false, kind: 'whitelist', reason: 'command not in whitelist' }
  }
  return { ok: true }
}
