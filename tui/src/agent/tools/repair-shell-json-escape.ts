// 复制自 agent-service@8cce5c34 business/tools/repair-shell-json-escape.ts（fork）。
// 剪除：apply_patch 分支（TUI v1 无 apply_patch 工具）。
import { layerLogger } from '../../logging/index.js'

const log = layerLogger('repair-shell-json-escape', 'tool', 'basic')

export function repairShellJsonOverEscape(command: string): string {
  if (!command.includes('\\"') && !command.includes("\\'")) return command
  const fixed = command.replace(/\\"/g, '"').replace(/\\'/g, "'")
  if (fixed !== command) {
    log.debug({ event: 'shell_json.over_escape_repaired' }, 'shell json over-escape repaired')
  }
  return fixed
}

/** 对 shell::exec（及同类）args 中的 command 做协议过转义修复；其它字段不动。 */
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
  return args
}
