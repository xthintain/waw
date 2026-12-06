/**
 * Built-in GitHub ecosystem discovery plugin (`github-discover`).
 *
 * Registers two on-demand model tools (`github::search` and `github::inspect`)
 * powered by the multi-lane fuzzy search engine and user-configured GitHub PAT.
 * Visible and toggleable in `/modules` like every other mechanism plugin.
 */
import type { BundledPlugin } from '../../plugin/bundled.js'
import type { ToolDefinition, ToolHandler } from '../../agent/types.js'
import { jsonResult, textResult } from '../../agent/tools/_result.js'
import {
  inspectGithubRepo,
  searchGithubDiscover,
  setDefaultGithubConfigDir,
  type DiscoverKind,
} from '../../github-discover/index.js'

export const GITHUB_DISCOVER_MODULE_ID = 'github-discover'
export const GITHUB_SEARCH_TOOL = 'github::search'
export const GITHUB_INSPECT_TOOL = 'github::inspect'

const VALID_KINDS = new Set<DiscoverKind>(['all', 'skill', 'mcp', 'plugin', 'project'])

const SEARCH_USAGE = `用多路模糊搜索引擎在 GitHub 查找插件、MCP Server、Skill（SKILL.md）与相关开源项目。
比直接 web::search 或原生 GitHub 搜索更强：自动中英扩展、拼写纠错、多路并行召回（含令牌驱动的 SKILL.md / MCP 代码检索）、本地模糊重排并压制高星杂烩噪声。

使用建议：
1. 明确目标形态时务必传 kind（skill / mcp / plugin / project），可大幅提升前排精度。
2. 支持中文自然需求（如 "数据库 mcp"、"浏览器自动化"）或英文/模糊拼写（如 "playwrigt"），也可直接传 "owner/repo"。
3. 选定 1~3 个候选后，再调用 github::inspect 一次拿 README 摘要、SKILL.md 路径和 npx/uvx 安装方式，不要盲装。`

const INSPECT_USAGE = `深度检视单个 GitHub 仓库（owner/repo 或 URL）：一次返回 README 精华摘要、SKILL.md 路径清单、package.json/README 检测到的 MCP 启动命令（npx/uvx）、代码插件文件及结构化安装建议。
适合在 github::search 选出候选后，向用户推荐或执行 plugin::install 前确认结构与用法。`

const searchDefinition: ToolDefinition = {
  name: GITHUB_SEARCH_TOOL,
  description:
    '模糊搜索 GitHub 上的 Skill（SKILL.md）、MCP Server、插件与开源项目：自动纠错、中英扩展、多路并行召回与本地模糊重排（已配置 GitHub Token 时自动解锁代码检索与高配额）。',
  inputSchema: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: '搜索词（支持中文需求、英文关键词、模糊拼写，或直接输入 owner/repo）',
      },
      kind: {
        type: 'string',
        enum: ['all', 'skill', 'mcp', 'plugin', 'project'],
        description: '筛选生态类别：all（默认综合）/ skill / mcp / plugin / project',
      },
      language: {
        type: 'string',
        description: '可选：按编程语言过滤，如 TypeScript、Python、Go、Rust',
      },
      limit: {
        type: 'number',
        description: '返回条数，默认 8，最大 20',
      },
      includeCode: {
        type: 'boolean',
        description: '可选：是否启用 GitHub Code Search（仅配置 Token 时有效，默认按令牌自动开启）',
      },
    },
    required: ['query'],
  },
  usage: SEARCH_USAGE,
  source: 'builtin',
  category: 'plugin',
}

const inspectDefinition: ToolDefinition = {
  name: GITHUB_INSPECT_TOOL,
  description:
    '检视单个 GitHub 仓库的 README 摘要、SKILL.md 路径、MCP 启动命令（npx/uvx）与安装建议，用于确认候选项目细节。',
  inputSchema: {
    type: 'object',
    properties: {
      repo: {
        type: 'string',
        description: '目标仓库，支持 owner/repo 或完整 GitHub URL',
      },
      subdir: {
        type: 'string',
        description: '可选：多 Skill 仓库中的子目录路径',
      },
      includeReadme: {
        type: 'boolean',
        description: '是否附带 README 精华摘要，默认 true',
      },
    },
    required: ['repo'],
  },
  usage: INSPECT_USAGE,
  source: 'builtin',
  category: 'plugin',
}

export const githubDiscoverPlugin: BundledPlugin = {
  name: GITHUB_DISCOVER_MODULE_ID,
  summary: 'GitHub 生态模糊搜索（插件 / MCP / Skill / 项目），支持 Token 加速与仓库检视',
  factory(api, host) {
    setDefaultGithubConfigDir(host.paths.configDir)

    api.modules.declare({
      id: GITHUB_DISCOVER_MODULE_ID,
      summary:
        'GitHub 生态发现（github::search、github::inspect）：利用 GitHub Token 与多路模糊重排精准搜索 Skill、MCP Server、插件及相关项目。关掉即不再向模型提供这两个工具。',
      owns: { tools: [GITHUB_SEARCH_TOOL, GITHUB_INSPECT_TOOL] },
    })

    const searchHandler: ToolHandler = async (args) => {
      const query = String(args.query ?? '').trim()
      if (!query) return textResult('query is required', true)

      const rawKind = String(args.kind ?? 'all')
        .trim()
        .toLowerCase() as DiscoverKind
      const kind: DiscoverKind = VALID_KINDS.has(rawKind) ? rawKind : 'all'
      const language = typeof args.language === 'string' ? args.language.trim() : undefined
      const limit = Math.min(Math.max(1, Number(args.limit ?? 8) || 8), 20)
      const includeCode = typeof args.includeCode === 'boolean' ? args.includeCode : undefined

      try {
        const result = await searchGithubDiscover({
          query,
          kind,
          language,
          limit,
          includeCode,
          configDir: host.paths.configDir,
        })

        // Return a concise, token-efficient projection tailored for LLM reasoning.
        return jsonResult({
          query: result.query,
          kind: result.kind,
          authMode: result.authMode,
          cached: result.cached,
          elapsedMs: result.elapsedMs,
          ...(result.corrections.length > 0 ? { corrections: result.corrections } : {}),
          ...(result.translations.length > 0 ? { translations: result.translations } : {}),
          lanes: result.lanesRun.map((l) => ({
            id: l.id,
            api: l.api,
            q: l.q,
            count: l.count,
            ...(l.error ? { error: l.error } : {}),
          })),
          rateLimited: result.rateLimited,
          ...(result.rateLimit ? { rateLimit: result.rateLimit } : {}),
          ...(result.warnings.length > 0 ? { warnings: result.warnings } : {}),
          hits: result.hits.map((h) => ({
            fullName: h.fullName,
            kind: h.kind,
            ...(h.secondaryKinds.length > 0 ? { secondaryKinds: h.secondaryKinds } : {}),
            score: h.score,
            stars: h.stars,
            language: h.language || undefined,
            updatedAt: h.updatedAt ? h.updatedAt.slice(0, 10) : undefined,
            description: h.description.slice(0, 220),
            matchReasons: h.matchReasons,
            installKind: h.installKind,
            installRef: h.installRef,
            ...(h.skillSubdir ? { skillSubdir: h.skillSubdir } : {}),
            ...(h.signals.skillPaths.length > 0 ? { skillPaths: h.signals.skillPaths } : {}),
            url: h.url,
          })),
        })
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true)
      }
    }

    const inspectHandler: ToolHandler = async (args) => {
      const repo = String(args.repo ?? '').trim()
      if (!repo) return textResult('repo is required', true)
      const subdir = typeof args.subdir === 'string' ? args.subdir.trim() : undefined
      const includeReadme = typeof args.includeReadme === 'boolean' ? args.includeReadme : true

      try {
        const detail = await inspectGithubRepo({
          repo,
          subdir,
          includeReadme,
          configDir: host.paths.configDir,
        })
        return jsonResult(detail)
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true)
      }
    }

    const r1 = host.tools.register(searchDefinition, searchHandler)
    if (!r1.ok) {
      throw new Error(`${GITHUB_SEARCH_TOOL} could not be registered: ${r1.reason ?? 'unknown'}`)
    }
    const r2 = host.tools.register(inspectDefinition, inspectHandler)
    if (!r2.ok) {
      host.tools.unregister(GITHUB_SEARCH_TOOL)
      throw new Error(`${GITHUB_INSPECT_TOOL} could not be registered: ${r2.reason ?? 'unknown'}`)
    }

    return () => {
      host.tools.unregister(GITHUB_SEARCH_TOOL)
      host.tools.unregister(GITHUB_INSPECT_TOOL)
    }
  },
}
