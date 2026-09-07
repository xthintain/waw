// 斜杠命令解析（纯逻辑，可测）：/new /resume /clear /help /tools
export type ChatCommand =
  | { type: 'new'; title?: string }
  | { type: 'resume'; pick?: string }
  | { type: 'clear' }
  | { type: 'help' }
  | { type: 'tools' }
  | { type: 'unknown'; name: string }

export const HELP_TEXT = [
  '/new [标题]   新建会话并切换',
  '/resume       列出可恢复会话；/resume <序号|id> 恢复',
  '/clear        清屏（重置滚动缓冲）',
  '/help         显示本帮助',
  '/tools        列出当前可用工具',
  'Esc            中断当前运行',
  'Ctrl+O         展开/折叠最近工具输出',
].join('\n')

/** 输入以 / 开头即命令；普通消息返回 null */
export function parseCommand(input: string): ChatCommand | null {
  if (!input.startsWith('/')) return null
  const body = input.slice(1).trim()
  const name = body.split(/\s+/)[0]?.toLowerCase() ?? ''
  const rest = body.slice(name.length).trim()
  switch (name) {
    case 'new':
      return { type: 'new', title: rest || undefined }
    case 'resume':
      return { type: 'resume', pick: rest || undefined }
    case 'clear':
      return { type: 'clear' }
    case 'help':
      return { type: 'help' }
    case 'tools':
      return { type: 'tools' }
    default:
      return { type: 'unknown', name }
  }
}
