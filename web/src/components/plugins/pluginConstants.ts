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
