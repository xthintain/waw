// 斜杠命令解析（纯逻辑，可测）：/new /resume /clear /help /tools
export type ChatCommand =
  | { type: 'new'; title?: string }
  | { type: 'resume'; pick?: string }
  | { type: 'clear' }
  | { type: 'help' }
  | { type: 'tools' }
  | { type: 'unknown'; name: string }

export const HELP_TEXT = [
  '/new [title]   start a new session and switch to it',
  '/resume        list resumable sessions; /resume <index|id> resumes one',
  '/clear         clear the view (resets scroll buffer)',
  '/help          show this help',
  '/tools         open tool/plugin hub panel (/hub)',
  'Esc            interrupt the current run',
  'Ctrl+O         expand/collapse the most recent tool output',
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
    case 'hub':
      return { type: 'tools' }
    default:
      return { type: 'unknown', name }
  }
}
