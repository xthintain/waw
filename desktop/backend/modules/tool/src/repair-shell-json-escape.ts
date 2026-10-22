/**
 * shell_exec 参数卫生（协议层）：只修模型把 JSON 的 `\"` / `\'` 写进 command 正文。
 * 不剥 cd、不改路径——多余 cd 靠默认 cwd 配置 + tool/system 提醒约束模型。
 */
import { layerLogger } from '@desktop/shared/logger'
import { sanitizeApplyPatchArgs } from './apply-patch-text'

const log = layerLogger('repair-shell-json-escape', 'tool', 'basic')

export function repairShellJsonOverEscape(command: string): string {
  if (!command.includes('\\"') && !command.includes("\\'")) return command
  const fixed = command.replace(/\\"/g, '"').replace(/\\'/g, "'")
  if (fixed !== command) {
    log.debug({ event: 'shell_json.over_escape_repaired' }, 'shell json over-escape repaired')
  }
  return fixed
}

/** 对 shell_exec（及同类）args 中的 command 做协议过转义修复；其它字段不动。 */
export function sanitizeShellToolArgs(args: unknown): unknown {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return args
  const record = args as Record<string, unknown>
  const command = record.command
  if (typeof command !== 'string') return args
  const fixed = repairShellJsonOverEscape(command)
  if (fixed === command) return args
  return { ...record, command: fixed }
}

export function sanitizeToolCallArgs(tool: string, args: unknown): unknown {
  if (tool === 'shell::exec' || tool === 'bash' || tool === 'run_command') {
    return sanitizeShellToolArgs(args)
  }
  if (tool === 'cmd::apply_patch' || tool === 'fs::apply_patch') {
    return sanitizeApplyPatchArgs(args)
  }
  return args
}
