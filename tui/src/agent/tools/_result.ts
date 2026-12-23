import type { CallToolResult, ToolHandler } from '../types.js'

export function textResult(text: string, isError = false): CallToolResult {
  return { content: [{ type: 'text', text }], isError }
}

export function jsonResult(value: unknown, isError = false): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    isError,
  }
}

export function unsupported(name: string, detail?: string): CallToolResult {
  return textResult(
    [
      `工具 ${name} 在 desktop 模式未启用完整能力。`,
      detail ?? '请改用本机可用工具（shell::exec / fs::* / tool::search 等），或稍后升级桌面宿主。',
    ].join('\n'),
    true,
  )
}

export function rustOnlyResult(name: string, reason?: string): CallToolResult {
  const detail = reason?.trim() ? `：${reason.trim()}` : ''
  return textResult(
    `工具 ${name} 依赖 waw-tools 原生运行时，当前不可用${detail}（请先运行 pnpm build:waw-tools）`,
    true,
  )
}

export function rustOnlyHandler(name: string): ToolHandler {
  return async () => rustOnlyResult(name)
}
