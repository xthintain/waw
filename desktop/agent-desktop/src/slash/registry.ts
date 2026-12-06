import { TUI_SLASH_COMMANDS } from './tui-commands'
import type { SlashCommandDef, SlashResourceItem } from './types'

/** Web-platform slash (goal/plan/…) — optional; TUI commands take precedence for desktop host. */
export const WEB_SLASH_COMMANDS: SlashCommandDef[] = [
  {
    name: 'goal',
    prefix: '/',
    description: '设定持续 pursuit 的目标（基于 loop 续跑）',
    usage: '/goal <目标> | /goal | /goal pause | /goal resume | /goal clear',
    category: 'builtin',
    implemented: true,
    argsRequired: false,
    argPlaceholder: '<目标>',
  },
  {
    name: 'plan',
    prefix: '/',
    description: 'Plan 模式：用 scaffold 生成有序必须完成清单（UI 展示，不进模型上下文）',
    usage: '/plan <目标> | /plan | /plan pause|resume|done|clear',
    category: 'builtin',
    implemented: true,
    argsRequired: false,
    argPlaceholder: '<目标>',
  },
  {
    name: 'loop',
    prefix: '/',
    description: '调度周期性提示',
    usage: '/loop [间隔] <提示>',
    category: 'builtin',
    implemented: true,
    argsRequired: false,
    argPlaceholder: '30m 检查 CI',
  },
  {
    name: 'btw',
    prefix: '/',
    description: '旁路提问，尽量不干扰主任务',
    usage: '/btw <问题>',
    category: 'builtin',
    implemented: true,
    argsRequired: true,
    argPlaceholder: '<问题>',
  },
  {
    name: 'workflow',
    prefix: '/',
    description: '工作流：列出/运行/状态/停止/保存（默认绑定当前会话）',
    usage: '/workflow [list|status|run|stop|save] …',
    category: 'builtin',
    implemented: true,
    argsRequired: false,
    argPlaceholder: 'run <模板名>',
  },
  {
    name: 'subagent',
    prefix: '/',
    description: '派发子 agent 执行任务（可多任务并发）',
    usage: '/subagent <任务描述> | /subagent --n 3 <多个任务>',
    category: 'builtin',
    implemented: true,
    argsRequired: true,
    argPlaceholder: '<任务描述>',
  },
]

/**
 * Desktop default: TUI commands first, then the web extras the TUI list does
 * not already cover. A shared name (`goal`, `plan`, `workflow`, …) appears once.
 */
const TUI_COMMAND_NAMES = new Set(TUI_SLASH_COMMANDS.map((command) => command.name))
export const SLASH_COMMANDS: SlashCommandDef[] = [
  ...TUI_SLASH_COMMANDS,
  ...WEB_SLASH_COMMANDS.filter((command) => !TUI_COMMAND_NAMES.has(command.name)),
]

const BUILTIN_SLASH_NAMES = new Set(SLASH_COMMANDS.map((command) => command.name))

export function isBuiltinSlashName(name: string): boolean {
  return BUILTIN_SLASH_NAMES.has(name.toLowerCase())
}

/** `$` 面板快捷：仅当查询匹配这些名字、且 Hub 无同名资源时使用 */
export const DOLLAR_PANEL_COMMANDS: Array<{
  name: string
  aliases?: string[]
  tab: 'skill' | 'mcp' | 'plugin'
  description: string
}> = [
  { name: 'skills', aliases: ['skill'], tab: 'skill', description: '打开 Skill 面板' },
  { name: 'mcps', aliases: ['mcp'], tab: 'mcp', description: '打开 MCP 面板' },
  { name: 'plugins', aliases: ['plugin'], tab: 'plugin', description: '打开插件面板' },
]

const GOAL_SUBCOMMANDS = ['pause', 'resume', 'clear', 'edit'] as const
const PLAN_SUBCOMMANDS = ['pause', 'resume', 'done', 'status', 'clear'] as const

export function isGoalSubcommand(token: string): boolean {
  return (GOAL_SUBCOMMANDS as readonly string[]).includes(token.toLowerCase())
}

export function isPlanSubcommand(token: string): boolean {
  return (PLAN_SUBCOMMANDS as readonly string[]).includes(token.toLowerCase())
}

export function listCommandsForPrefix(prefix: '/' | '$'): SlashCommandDef[] {
  return SLASH_COMMANDS.filter((c) => c.prefix === prefix)
}

export function findCommand(prefix: '/' | '$', name: string): SlashCommandDef | undefined {
  const lower = name.toLowerCase()
  return SLASH_COMMANDS.find(
    (c) =>
      c.prefix === prefix &&
      (c.name === lower || c.aliases?.some((a) => a.toLowerCase() === lower)),
  )
}

export function findDollarPanelCommand(
  name: string,
): (typeof DOLLAR_PANEL_COMMANDS)[number] | undefined {
  const lower = name.toLowerCase()
  return DOLLAR_PANEL_COMMANDS.find(
    (c) => c.name === lower || c.aliases?.some((a) => a.toLowerCase() === lower),
  )
}

export function findResourceByName(
  resources: SlashResourceItem[],
  name: string,
): SlashResourceItem | undefined {
  const lower = name.toLowerCase()
  const exact = resources.find((r) => r.name.toLowerCase() === lower)
  if (exact) return exact
  const starts = resources.filter((r) => r.name.toLowerCase().startsWith(lower))
  if (starts.length === 1) return starts[0]
  return undefined
}
