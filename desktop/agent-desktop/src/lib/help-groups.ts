/**
 * How the help panel orders the slash commands.
 *
 * `TUI_SLASH_COMMANDS` stays the only source of commands; this table only says
 * which section each one belongs to. A command the table does not know falls
 * into 其他, so adding a command never makes it invisible in `/help`.
 */
import { TUI_SLASH_COMMANDS } from '../slash/tui-commands'
import type { SlashCommandDef } from '../slash/types'

export type HelpGroup = {
  id: string
  title: string
  commands: SlashCommandDef[]
}

/**
 * `/quit` is dispatched by the shell but deliberately kept out of the slash
 * palette (closing the window belongs to the window), so the panel adds it.
 */
const QUIT: SlashCommandDef = {
  name: 'quit',
  prefix: '/',
  description: '关闭桌面窗口（与点右上角 × 相同）',
  usage: '/quit',
  category: 'builtin',
  implemented: true,
  argsRequired: false,
}

const SECTIONS: Array<{ id: string; title: string; names: string[] }> = [
  { id: 'session', title: '会话', names: ['new', 'resume', 'clear', 'compact', 'quit'] },
  { id: 'plan', title: '计划与目标', names: ['plan', 'goal'] },
  {
    id: 'work',
    title: '任务与工作流',
    names: ['subagent', 'btw', 'loop', 'explore', 'workflow'],
  },
  {
    id: 'config',
    title: '项目与配置',
    names: ['init', 'model', 'reasoning', 'config', 'tools', 'skills', 'plugins', 'modules'],
  },
  { id: 'help', title: '帮助', names: ['help'] },
]

export function helpGroups(commands: SlashCommandDef[] = TUI_SLASH_COMMANDS): HelpGroup[] {
  const all = commands.some((command) => command.name === 'quit') ? commands : [...commands, QUIT]
  const byName = new Map(all.map((command) => [command.name, command]))
  const seen = new Set<string>()

  const groups = SECTIONS.map((section) => {
    const rows: SlashCommandDef[] = []
    for (const name of section.names) {
      const command = byName.get(name)
      if (!command) continue
      rows.push(command)
      seen.add(name)
    }
    return { id: section.id, title: section.title, commands: rows }
  }).filter((group) => group.commands.length > 0)

  const rest = all.filter((command) => !seen.has(command.name))
  if (rest.length > 0) groups.push({ id: 'other', title: '其他', commands: rest })
  return groups
}
