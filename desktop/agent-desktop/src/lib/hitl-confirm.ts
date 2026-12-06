import type { PendingHitl } from '../agent/hitl-store'

export interface HitlViewModel {
  mode: 'binary_confirm' | 'question'
  risk: 'danger' | 'neutral'
  title: string
  subtitle?: string
  rule?: string
  shellEnv?: string
  command?: string
  markdownPrompt?: string
  allowLabel: string
  denyLabel: string
}

const SHELL_BLACKLIST_RE =
  /^Shell command matched the blacklist rule "([^"]+)"(?:\s*\(([^)]+)\))?\.\s*Run it anyway\?(?:\r?\n\r?\n([\s\S]*))?$/

const TOOL_BLACKLIST_RE =
  /^Tool "([^"]+)" matched the blacklist rule "([^"]+)"\.\s*Run it anyway\?$/

const GENERIC_TOOL_APPROVAL_RE = /^允许执行工具\s+.+？$/

/**
 * Derive the presentation model for a pending HITL request.
 *
 * Binary approval requests (`shell_approval` / `tool_approval`, plus legacy
 * checkpoints that only persisted the blacklist prompt string) render strictly
 * two clear actions ("拒绝" / "允许执行") instead of a free-text input box.
 */
export function buildHitlView(pending: PendingHitl): HitlViewModel {
  if (pending.options && pending.options.length > 0) {
    return {
      mode: 'question',
      risk: 'neutral',
      title: '需要选择',
      markdownPrompt: pending.prompt,
      allowLabel: '提交',
      denyLabel: '取消',
    }
  }

  const shellMatch = SHELL_BLACKLIST_RE.exec(pending.prompt.trim())
  if (pending.kind === 'shell_approval' || pending.shell || shellMatch) {
    const rule = pending.shell?.matchedRule ?? shellMatch?.[1]
    const shellEnv = shellMatch?.[2]
    const command = pending.shell?.command ?? shellMatch?.[3]?.trim()
    return {
      mode: 'binary_confirm',
      risk: 'danger',
      title: '安全确认',
      subtitle: rule
        ? '该 Shell 命令命中了安全黑名单规则，是否仍允许执行？'
        : '该 Shell 命令需要确认，是否允许执行？',
      ...(rule ? { rule } : {}),
      ...(shellEnv ? { shellEnv } : {}),
      ...(command ? { command } : {}),
      ...(!command && !shellMatch ? { markdownPrompt: pending.prompt } : {}),
      allowLabel: '允许执行',
      denyLabel: '拒绝',
    }
  }

  const toolMatch = TOOL_BLACKLIST_RE.exec(pending.prompt.trim())
  if (toolMatch) {
    return {
      mode: 'binary_confirm',
      risk: 'danger',
      title: '安全确认',
      subtitle: `工具「${toolMatch[1]}」命中了安全黑名单规则，是否仍允许执行？`,
      rule: toolMatch[2],
      allowLabel: '允许执行',
      denyLabel: '拒绝',
    }
  }

  if (pending.kind === 'tool_approval' || GENERIC_TOOL_APPROVAL_RE.test(pending.prompt.trim())) {
    return {
      mode: 'binary_confirm',
      risk: 'neutral',
      title: '执行确认',
      markdownPrompt: pending.prompt,
      allowLabel: '允许执行',
      denyLabel: '拒绝',
    }
  }

  return {
    mode: 'question',
    risk: 'neutral',
    title: '需要回复',
    markdownPrompt: pending.prompt,
    allowLabel: '提交',
    denyLabel: '取消',
  }
}
