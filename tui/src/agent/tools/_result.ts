import type { CallToolResult } from '../types.js'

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
