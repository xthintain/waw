import type { SlashCommandDef, SlashSuggestItem } from './types'

export const SLASH_COMMANDS: SlashCommandDef[] = [
  {
    name: 'goal',
    prefix: '/',
    description: '设定持续 pursuit 的目标（基于 loop 续跑）',
    usage: '/goal <目标> | /goal status|pause|resume|clear',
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
    description: '工作流（预装接口）',
    usage: '/workflow [run|pause|resume|stop|save] …',
    category: 'builtin',
    implemented: false,
  },
  {
    name: 'skill',
    prefix: '$',
    description: '列出或调用 Skill',
    usage: '$skill [名称]',
    category: 'resource',
    implemented: true,
    aliases: ['skills'],
  },
  {
    name: 'mcp',
    prefix: '$',
    description: '打开 MCP 扩展',
    usage: '$mcp',
    category: 'resource',
    implemented: true,
    aliases: ['mcps'],
  },
  {
    name: 'plugin',
    prefix: '$',
    description: '打开插件管理',
    usage: '$plugin',
    category: 'resource',
    implemented: true,
    aliases: ['plugins'],
  },
]

const GOAL_SUBCOMMANDS = ['status', 'pause', 'resume', 'clear', 'edit'] as const

export function isGoalSubcommand(token: string): boolean {
  return (GOAL_SUBCOMMANDS as readonly string[]).includes(token.toLowerCase())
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

export function toSuggestItems(prefix: '/' | '$', query: string): SlashSuggestItem[] {
  const q = query.toLowerCase()
  return listCommandsForPrefix(prefix)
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
