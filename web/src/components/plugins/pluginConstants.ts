import type {
  McpHubConfig,
  PluginHubEntry,
  PluginKind,
  PluginPackageConfig,
  SkillHubConfig,
} from '@waw/shared-types'

export const KIND_LABEL: Record<PluginKind, string> = {
  mcp: 'MCP',
  skill: 'Skill',
  plugin: 'Plugin',
  hook: 'Hook',
}

/** 三类工具差异化特性元数据：图标 / 主题色 / 一句话特性 / 加载策略 */
export interface KindMeta {
  icon: string
  /** 卡片主色（Tailwind 前缀，拼接 bar/badge） */
  accent: string
  bar: string
  badge: string
  trait: string
  loadHint: string
}

export const KIND_META: Record<PluginKind, KindMeta> = {
  mcp: {
    icon: '🔌',
    accent: 'sky',
    bar: 'border-sky-200 bg-sky-50/60',
    badge: 'bg-sky-100 text-sky-800',
    trait: 'MCP 服务器 · 协议工具',
    loadHint: 'search_tools → load_tools 加载',
  },
  skill: {
    icon: '🧠',
    accent: 'emerald',
    bar: 'border-emerald-200 bg-emerald-50/60',
    badge: 'bg-emerald-100 text-emerald-800',
    trait: 'Agent Skill · 能力指令',
    loadHint: 'search_tools → load_tools 加载',
  },
  plugin: {
    icon: '📦',
    accent: 'violet',
    bar: 'border-violet-200 bg-violet-50/60',
    badge: 'bg-violet-100 text-violet-800',
    trait: 'Plugin · 工具集成包',
    loadHint: 'search_tools → load_tools 加载',
  },
  hook: {
    icon: '⚡',
    accent: 'amber',
    bar: 'border-amber-200 bg-amber-50/60',
    badge: 'bg-amber-100 text-amber-800',
    trait: 'Hook · 工具执行后回调',
    loadHint: '编辑/创建代码文件后自动触发',
  },
}

/** 书籍（宿主目录聚合多个子 skill）用 📚 */
export function kindIcon(kind: PluginKind, isBook: boolean): string {
  if (isBook) return '📚'
  return KIND_META[kind].icon
}

export const STATUS_LABEL: Record<PluginHubEntry['status'], string> = {
  connected: '已连接',
  installed: '已安装',
  error: '异常',
  disabled: '已禁用',
}

export type FilterKind = 'all' | PluginKind

export const EMPTY_MCP: McpHubConfig = { command: '', args: [], env: {} }
export const EMPTY_SKILL: SkillHubConfig = { path: '', host: 'cursor' }
export const EMPTY_PLUGIN: PluginPackageConfig = { packageRef: '', version: '' }
