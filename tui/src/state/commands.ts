// 斜杠命令解析（纯逻辑，可测）：/new /resume /clear /help /tools
import { COLOR } from '../theme.js'
import { clipLine, type Line } from '../ui/viewport-lines.js'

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

// — slash 候选层（输入 / 时快速匹配；纯逻辑，可测） ————————————————————————

/** 候选命令（显示名 + 一句 desc；渲染层只取 name——单行候选 clip 后只有名称） */
export interface SlashCommand {
  name: string
  desc: string
}

export const SLASH_COMMANDS: SlashCommand[] = [
  { name: 'new', desc: 'start new session' },
  { name: 'resume', desc: 'switch session' },
  { name: 'clear', desc: 'clear view' },
  { name: 'help', desc: 'show help' },
  { name: 'tools', desc: 'tool & plugin hub' },
]

/** hub 别名（/hub → /tools）：仅整词命中（前缀吞并会让 /h 双出 help+tools，设计 §3.1） */
const SLASH_ALIASES: Record<string, string> = { hub: 'tools' }

/** 候选：`/` 开头，首 token 前缀匹配 name（带参命令仍命中）；hub 别名整词 → tools；无匹配 [] */
export function matchSlashCommands(input: string): SlashCommand[] {
  if (!input.startsWith('/')) return []
  const body = input.slice(1).trim().toLowerCase()
  const token = body.split(/\s+/)[0] ?? ''
  if (!token) return SLASH_COMMANDS
  const out: SlashCommand[] = []
  for (const c of SLASH_COMMANDS) {
    if (c.name.startsWith(token)) out.push(c)
  }
  const aliasTarget = SLASH_ALIASES[token]
  if (aliasTarget) {
    const hit = SLASH_COMMANDS.find((c) => c.name === aliasTarget)
    if (hit && !out.includes(hit)) out.push(hit)
  }
  return out
}

/** Tab 循环步进（wrap；len=0 → 0） */
export function slashCycle(delta: number, len: number): number {
  if (len <= 0) return 0
  return ((delta % len) + len) % len
}

/**
 * 候选行（1 行水平）：当前项 accent+bold（唯一亮处），其余 ghostFaint+dim；
 * 段间双空格；整行 clipLine 防换行（帧恒等式）。无候选 → `unknown: /<body>`。
 */
export function slashHintLine(
  candidates: SlashCommand[],
  sel: number,
  input: string,
  columns: number,
): Line {
  if (candidates.length === 0) {
    const body = input.startsWith('/') ? input.slice(1).trim() : input
    return clipLine([{ text: `unknown: /${body}`, color: COLOR.ghostFaint, dim: true }], columns)
  }
  const segs: Line = []
  candidates.forEach((c, i) => {
    const selected = i === sel
    if (i > 0) segs.push({ text: '  ', color: COLOR.ghostFaint, dim: true })
    segs.push({
      text: `${selected ? '' : ' '}/${c.name}`,
      color: selected ? COLOR.accent : COLOR.ghostFaint,
      dim: !selected,
      bold: selected,
    })
  })
  return clipLine(segs, columns)
}
