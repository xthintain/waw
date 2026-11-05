import type { PluginKind } from '@waw/shared-types'
import { TUI_SLASH_COMMANDS } from './tui-commands'
import type { SlashCommandDef, SlashResourceItem, SlashSuggestItem } from './types'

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

function kindLabel(kind: PluginKind): string {
  if (kind === 'skill') return 'Skill'
  if (kind === 'mcp') return 'MCP'
  if (kind === 'hook') return 'Hook'
  return '插件'
}

/**
 * `$` 补全运行时角标：进程连接态，不是「工具 schema 已进模型」。
 * 内置常驻；MCP 用已连接/未连接/连接失败；skill/plugin 不展示误导性「已加载」。
 */
export function resourceRuntimeLabel(r: SlashResourceItem): string {
  if (r.kind === 'hook') return ' · 始终启用'
  if (r.readonly || r.id === 'hub:builtin') return ' · 常驻'
  if (r.kind === 'mcp') {
    if (r.status === 'error') return ' · 连接失败'
    if (r.status === 'connected' || r.loaded) return ' · 已连接'
    return ' · 未连接'
  }
  return ''
}

/** `/` 内置命令补全 */
export function toSuggestItems(prefix: '/' | '$', query: string): SlashSuggestItem[] {
  if (prefix === '$') return []
  const q = query.toLowerCase()
  return listCommandsForPrefix('/')
    .filter((c) => !q || c.name.startsWith(q) || c.aliases?.some((a) => a.startsWith(q)))
    .map((c) => ({
      id: `${c.prefix}${c.name}`,
      prefix: c.prefix,
      label: `${c.prefix}${c.name}`,
      description: c.description,
      insertText: `${c.prefix}${c.name}${c.argsRequired ? ' ' : ''}`,
      implemented: c.implemented,
    }))
}

/**
 * `$` 资源补全：按 Hub 中 skill/mcp/plugin **名称**前缀/包含匹配。
 * 空查询或匹配面板关键字时，附带「打开面板」项。
 */
export function toDollarResourceSuggestItems(
  query: string,
  resources: SlashResourceItem[],
): SlashSuggestItem[] {
  const q = query.trim().toLowerCase()
  const matched = resources
    .filter((r) => {
      if (!q) return true
      const name = r.name.toLowerCase()
      const desc = (r.description ?? '').toLowerCase()
      return name.startsWith(q) || name.includes(q) || desc.includes(q)
    })
    .slice()
    .sort((a, b) => {
      const an = a.name.toLowerCase()
      const bn = b.name.toLowerCase()
      if (q) {
        const aStarts = an.startsWith(q) ? 0 : 1
        const bStarts = bn.startsWith(q) ? 0 : 1
        if (aStarts !== bStarts) return aStarts - bStarts
      }
      if (a.kind !== b.kind) return a.kind.localeCompare(b.kind)
      return an.localeCompare(bn)
    })
    .slice(0, 24)
    .map((r) => ({
      id: `$${r.id}`,
      prefix: '$' as const,
      label: `$${r.name}`,
      description: `${kindLabel(r.kind)}${resourceRuntimeLabel(r)}${
        r.description ? ` — ${r.description}` : ''
      }`,
      insertText: `$${r.name}`,
      implemented: true,
    }))

  const panelItems: SlashSuggestItem[] = []
  for (const panel of DOLLAR_PANEL_COMMANDS) {
    const names = [panel.name, ...(panel.aliases ?? [])]
    if (!q || names.some((n) => n.startsWith(q) || n.includes(q))) {
      // Hub 已有同名资源时不抢补全位
      const clash = resources.some((r) => names.includes(r.name.toLowerCase()))
      if (clash && q && names.some((n) => n === q)) continue
      panelItems.push({
        id: `$panel:${panel.tab}`,
        prefix: '$',
        label: `$${panel.name}`,
        description: panel.description,
        insertText: `$${panel.name}`,
        implemented: true,
      })
    }
  }

  return [...matched, ...panelItems]
}

/** @ 引用：常见路径提示（无后端文件树时的轻量补全） */
export function atPathSuggestions(query: string): SlashSuggestItem[] {
  const seeds = [
    'src/',
    'web/src/',
    'services/agent-service/',
    'packages/',
    'docs/',
    'README.md',
    'package.json',
    'infra/',
  ]
  const q = query.toLowerCase()
  return seeds
    .filter((p) => !q || p.toLowerCase().includes(q) || p.toLowerCase().startsWith(q))
    .slice(0, 8)
    .map((p) => ({
      id: `@${p}`,
      prefix: '@' as const,
      label: `@${p}`,
      description: p.endsWith('/') ? '文件夹' : '文件',
      insertText: `@${p}`,
      implemented: true,
    }))
}
