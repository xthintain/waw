// Agent / 插件 Hub 契约。

import type { ToolDefinition } from './tools.js'

export interface Agent {
  id: string
  userId: string
  name: string
  model: string
  tools: string[]
  createdAt: string
}

/** 插件 Hub 聚合类型：MCP server / Skill / 通用 Plugin 包 / 内置 hook（无工具、仅执行后钩子） */
export type PluginKind = 'mcp' | 'skill' | 'plugin' | 'hook'

/** Hub 条目运行态（仅 MCP 有 connected/error；其余为 installed/disabled） */
export type PluginHubStatus = 'installed' | 'connected' | 'error' | 'disabled'

export interface McpHubConfig {
  command: string
  args?: string[]
  env?: Record<string, string>
  /** npm 安装来源；手动填写 command 时为 manual（历史 github 条目只读展示） */
  installSource?: 'npm' | 'github' | 'manual'
  /** 原始 npm 包名（不含版本） */
  packageRef?: string
  /** 用户请求的版本（可空 = latest） */
  version?: string
  /** npm 解析后的实际版本 */
  resolvedVersion?: string
  /** 项目本地安装目录（相对或绝对），如 data/plugins/<id> */
  installPath?: string
  /** npm 包 package.json.repository 指向的 GitHub 仓库（owner/repo），用于展示与溯源 */
  githubRepo?: string
  /** 最近一次成功连接时列出的工具名（进程未启动时供 search/load 解析） */
  discoveredTools?: Array<{ name: string; description?: string }>
}

export interface SkillHubConfig {
  /** skill 目录或标识符（如 .cursor/skills/xxx/SKILL.md） */
  path: string
  host?: 'cursor' | 'claude' | 'codex' | 'kimi' | string
  /** 绑定为一个 skill 的 md 文件（相对 path，SKILL.md 在前）；空则只读主 SKILL.md */
  files?: string[]
  /** 源宿主根目录（聚合为"书"的根，如 my_idea/web-reverse） */
  root?: string
  /** 复制到项目本地的路径（如 data/plugins/web-reverse） */
  installPath?: string
  /** 书内子 skill 元数据（整体复制宿主目录时收集） */
  skills?: Array<{
    name: string
    path: string
    description?: string
  }>
  /** 来源：github = tarball 下载安装；clawhub = ClawHub ZIP 下载安装 */
  source?: 'github' | 'clawhub'
  /** GitHub 仓库 fullName（owner/repo） */
  githubRepo?: string
  /** 安装时使用的 branch / tag / SHA */
  githubRef?: string
  /** 书根相对仓库的子目录 */
  subdir?: string
  /** ClawHub 引用（owner/slug） */
  clawhubRef?: string
  /** ClawHub 包 _meta.json 里的版本号 */
  clawhubVersion?: string
  /** ClawHub 条目页 */
  clawhubUrl?: string
}

export type PluginPackageSource = 'npm' | 'local'

export interface PluginPackageConfig {
  /** npm 包名或本地路径 */
  packageRef: string
  version?: string
  source?: PluginPackageSource
  /** npm 包 package.json.repository 指向的 GitHub 仓库（owner/repo） */
  githubRepo?: string
}

export type PluginHubConfig = McpHubConfig | SkillHubConfig | PluginPackageConfig

/** 插件 Hub 条目：只管工具信息/配置/安装/删除，不含运行时编排 */
export interface PluginHubEntry {
  id: string
  kind: PluginKind
  name: string
  description?: string
  config: PluginHubConfig
  status: PluginHubStatus
  statusMessage?: string
  toolCount: number
  tools: ToolDefinition[]
  /** 内置工具包等不可删除条目 */
  readonly?: boolean
  /** 进程是否已激活/已连接（与本轮 tools[] 广告面解耦；扩展工具需 load_tools） */
  loaded?: boolean
  /** 累计使用次数（扩展工具 brief 目录排序） */
  useCount?: number
  installedAt: string
  updatedAt: string
}

export interface InstallPluginRequest {
  kind: PluginKind
  name: string
  description?: string
  config: PluginHubConfig
}

export interface UpdatePluginRequest {
  name?: string
  description?: string
  config?: PluginHubConfig
}

/** npm 一键安装：包名解析为 MCP npx 启动配置 */
export interface InstallPluginRefRequest {
  /** npm 包名（如 browser-use-mcp、@scope/pkg） */
  ref: string
  name?: string
  version?: string
  description?: string
  env?: Record<string, string>
}

/**
 * 模型/agent 自主安装插件的预设接口。
 * 与 InstallPluginRefRequest 同形，保留 requestedBy 供审计与后续策略扩展。
 */
export interface AgentInstallPluginRequest extends InstallPluginRefRequest {
  requestedBy?: 'agent' | 'user' | 'system'
}

/** Claude (.mcp.json) / Codex (config.toml) MCP 配置导入 */
export type PluginImportSource = 'claude' | 'codex' | 'auto'

export interface ImportPluginsRequest {
  /** 原始配置文本（JSON / TOML） */
  content: string
  /** 默认 auto：先试 JSON mcpServers，再试 TOML mcp_servers */
  source?: PluginImportSource
  /**
   * 已存在同名插件时的策略：
   * - skip（默认）：跳过
   * - error：该条记入 errors，不安装
   * - replace：先卸载再装（仅非 readonly）
   */
  onExists?: 'skip' | 'error' | 'replace'
}

export interface ImportPluginSkipped {
  name: string
  reason: string
}

export interface ImportPluginError {
  name?: string
  message: string
}

export interface ImportPluginsResult {
  detectedSource: 'claude' | 'codex'
  installed: PluginHubEntry[]
  skipped: ImportPluginSkipped[]
  errors: ImportPluginError[]
}

/** resolve-ref 预览结果 */
export interface ResolvePluginRefResult {
  source: 'npm'
  ref: string
  /** 规范化包名（不含版本） */
  packageName: string
  version?: string
  suggestedName: string
  /** 传给 npm install 的 spec（pkg 或 pkg@version） */
  installSpec: string
  /** 待本地安装的 MCP 元数据（command 在 install 后写入） */
  mcpConfig: McpHubConfig
}

/** npm 模糊搜索（相似插件） */
export interface SearchPluginRefRequest {
  /** 搜索关键词（包名片段 / 描述） */
  q: string
  /** 返回条数，默认 8，最大 20 */
  limit?: number
}

export interface SearchPluginRefHit {
  name: string
  version: string
  description?: string
  /** npm 综合分（越高越相关） */
  score: number
  keywords?: string[]
}

export interface SearchPluginRefResult {
  query: string
  hits: SearchPluginRefHit[]
}

/**
 * 市场聚合搜索源：
 * - npm：registry.npmjs.org（已有）
 * - github：GitHub 仓库搜索（全仓库，Search 语法透传）
 * - mcp-registry：官方 MCP Registry（registry.modelcontextprotocol.io，免鉴权）
 * - clawhub：ClawHub skill 市场（clawhub.ai，免鉴权）
 */
export type MarketSource = 'npm' | 'github' | 'mcp-registry' | 'clawhub'

export interface MarketSearchRequest {
  q: string
  /** 默认全部源 */
  sources?: MarketSource[]
  /** 每个源返回条数，默认 10，最大 30 */
  limit?: number
  sort?: 'relevance' | 'stars' | 'updated'
}

/** 统一市场命中：installRef 是该源的稳定安装引用（安装阶段按 source 解释） */
export interface MarketSearchHit {
  source: MarketSource
  /** npm 包名 / GitHub owner/repo / mcp-registry 的 npm identifier / clawhub owner/slug */
  installRef: string
  name: string
  description?: string
  version?: string
  kind?: PluginKind
  /** 人类可读条目页 */
  url?: string
  /** 源码仓库（若有） */
  repoUrl?: string
  stars?: number
  updatedAt?: string
  /** 源相关附加信息（下载量、传输类型等），仅用于展示 */
  meta?: Record<string, string | number | boolean>
}

/** GitHub 书预览：安装前确认结构与子目录。 */
export interface GithubSkillCandidate {
  /** 书根相对仓库路径（'' 表示仓库根） */
  dir: string
  /** SKILL.md 相对仓库路径 */
  skillMd: string
  name?: string
  description?: string
}

export interface GithubRepoPreview {
  fullName: string
  description?: string
  defaultBranch: string
  stars: number
  pushedAt?: string
  language?: string
  license?: string
  topics?: string[]
  /** README 纯文本（截断） */
  readme?: string
  skillCandidates: GithubSkillCandidate[]
  /** 深度 ≤2 的目录（供选择书根），hasSkills 表示其下存在 SKILL.md */
  subdirs: Array<{ dir: string; hasSkills: boolean }>
}

export interface ResolveGithubRefRequest {
  ref: string
  /** 覆盖 ref 里的 branch/tag/SHA */
  version?: string
  /** 覆盖 ref 里的子目录 */
  subdir?: string
}

export interface ResolveGithubRefResult {
  owner: string
  repo: string
  ref?: string
  subdir?: string
  /** 规范化后的引用：owner/repo[@ref][/subdir] */
  installRef: string
  preview: GithubRepoPreview
}

/** GitHub 一键安装：tarball 下载 → 子目录 → 自动分类（skill / plugin 书）。 */
export interface InstallGithubRequest {
  ref: string
  name?: string
  version?: string
  subdir?: string
  description?: string
}

/** ClawHub skill 预览：ZIP 清单 + SKILL.md 摘要 + 官方元数据。 */
export interface ClawhubSkillPreview {
  owner: string
  slug: string
  installRef: string
  url: string
  name: string
  description?: string
  version?: string
  publishedAt?: string
  ownerHandle?: string
  downloads?: number
  stars?: number
  /** ClawHub 官方标记（true 时安装会被拒绝） */
  suspicious?: boolean
  /** 书根下的相对路径清单 */
  files: string[]
  /** SKILL.md 纯文本（截断） */
  skillMd?: string
}

export interface ResolveClawhubRefRequest {
  ref: string
  /** 指定版本（默认 latest） */
  version?: string
}

export interface ResolveClawhubRefResult {
  owner: string
  slug: string
  installRef: string
  preview: ClawhubSkillPreview
}

/** ClawHub 一键安装：ZIP 下载 → 安全解压 → 登记为 skill 书。 */
export interface InstallClawhubRequest {
  ref: string
  version?: string
  name?: string
  description?: string
}

export interface MarketSearchResult {
  query: string
  hits: MarketSearchHit[]
  /** 单源失败不影响其它源 */
  errors?: Array<{ source: MarketSource; message: string }>
  /** GitHub 匿名限速导致结果不完整时为 true */
  rateLimited?: boolean
}
