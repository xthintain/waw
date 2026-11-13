// install_plugin：LLM 可调用，触发插件 Hub npm 安装并注册 MCP 工具。
import type { CallToolResult, ToolDefinition, PluginHubEntry } from '@desktop/shared-types'
import type { PluginHubService } from '@desktop/plugin/hub/plugin-hub.service'
import type { ToolHandler, ToolRegistry } from '@desktop/shared/tools/tool-registry'
import { BUILTIN_PLUGIN_ID } from '@desktop/shared/tools/builtin-ids'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('install-plugin', 'tool', 'basic')

export const installPluginTool: ToolDefinition = {
  name: 'plugin::install',
  description:
    '安装插件到项目本地（data/plugins/<id>）并写入 Hub 元数据。ref 可以是 npm 包名（browser-use-mcp、@scope/pkg）、GitHub 仓库（owner/repo、owner/repo/subdir@branch、完整 URL）或 ClawHub skill（owner/slug，建议加 clawhub: 前缀）——后两者按目录自动识别 skill / plugin 书。可用 list_plugins / configure_plugin / reload_plugin / uninstall_plugin 管理。',
  inputSchema: {
    type: 'object',
    properties: {
      ref: {
        type: 'string',
        description:
          'npm 包名、GitHub 引用（owner/repo[/subdir][@branch]）或 ClawHub 引用（clawhub:owner/slug）',
      },
      source: {
        type: 'string',
        enum: ['auto', 'npm', 'github', 'clawhub'],
        description:
          '默认 auto：clawhub: 前缀 → ClawHub；含 / 的引用按 GitHub 处理；@scope/pkg 仍是 npm',
      },
      subdir: { type: 'string', description: 'GitHub 书根子目录（如 skills/pdf）' },
      name: { type: 'string', description: 'Hub 中显示名称（可选，默认从包名/目录名推导）' },
      version: { type: 'string', description: 'npm 版本号，或 GitHub branch/tag/SHA（可选）' },
      pluginDescription: { type: 'string', description: 'Hub 中显示的插件说明（可选）' },
    },
    required: ['ref'],
  },
  usage:
    '安装插件到项目本地：npm 包或 GitHub 仓库（owner/repo[/subdir][@branch]）。安装成功后工具自动注册（仅 MCP）。',
  source: 'builtin',
}

export function createInstallPluginHandler(hub: PluginHubService): ToolHandler {
  return async (args, ctx): Promise<CallToolResult> => {
    const requestId = ctx.requestId
    const ref = String(args.ref ?? '').trim()
    log.info(
      { requestId, event: 'plugin.install.start', ref: ref || undefined },
      'plugin::install start',
    )
    const t0 = Date.now()
    if (!ref) {
      return { content: [{ type: 'text', text: 'ref is required' }], isError: true }
    }
    try {
      const source = parseSource(args.source)
      const useClawhub = source === 'clawhub' || (source !== 'npm' && looksLikeClawhubRef(ref))
      const useGithub =
        !useClawhub && (source === 'github' || (source !== 'npm' && looksLikeGithubRef(ref)))
      const entry = useClawhub
        ? await hub.installClawhub({
            ref,
            name: args.name ? String(args.name) : undefined,
            version: args.version ? String(args.version) : undefined,
            description: args.pluginDescription ? String(args.pluginDescription) : undefined,
          })
        : useGithub
          ? await hub.installGithub({
              ref,
              name: args.name ? String(args.name) : undefined,
              version: args.version ? String(args.version) : undefined,
              subdir: args.subdir ? String(args.subdir) : undefined,
              description: args.pluginDescription ? String(args.pluginDescription) : undefined,
            })
          : await hub.agentInstall({
              ref,
              name: args.name ? String(args.name) : undefined,
              version: args.version ? String(args.version) : undefined,
              description: args.pluginDescription ? String(args.pluginDescription) : undefined,
              requestedBy: 'agent',
            })
      log.info(
        { requestId, event: 'plugin.install.done', ms: Date.now() - t0, ref, status: entry.status },
        'plugin::install done',
      )
      return {
        content: [{ type: 'text', text: JSON.stringify(summarizeInstall(entry), null, 2) }],
        isError: entry.status === 'error',
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      log.error(
        { requestId, event: 'plugin.install.failed', ms: Date.now() - t0, ref, err: msg },
        'plugin::install failed',
      )
      return { content: [{ type: 'text', text: msg }], isError: true }
    }
  }
}

function parseSource(raw: unknown): 'auto' | 'npm' | 'github' | 'clawhub' | undefined {
  return raw === 'github' || raw === 'npm' || raw === 'auto' || raw === 'clawhub' ? raw : undefined
}

/** `clawhub:owner/slug` 或 ClawHub 条目 URL。 */
function looksLikeClawhubRef(ref: string): boolean {
  return /^clawhub:/i.test(ref) || /^https?:\/\/(?:www\.)?clawhub\.ai\//i.test(ref)
}

/** `owner/repo`、`gh:` 或完整 GitHub URL；`@scope/pkg` 仍按 npm 处理。 */
function looksLikeGithubRef(ref: string): boolean {
  if (/^gh:/i.test(ref)) return true
  if (/^https?:\/\/(?:www\.)?github\.com\//i.test(ref)) return true
  if (ref.startsWith('@')) return false
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+/.test(ref)
}

function summarizeInstall(entry: PluginHubEntry): Record<string, unknown> {
  const cfg = entry.config as {
    packageRef?: string
    installPath?: string
    resolvedVersion?: string
    githubRepo?: string
    githubRef?: string
    subdir?: string
    clawhubRef?: string
    clawhubVersion?: string
    clawhubUrl?: string
  }
  return {
    id: entry.id,
    name: entry.name,
    kind: entry.kind,
    status: entry.status,
    statusMessage: entry.statusMessage,
    toolCount: entry.toolCount,
    tools: entry.tools.map((t) => t.name),
    packageRef: cfg.packageRef,
    installPath: cfg.installPath,
    resolvedVersion: cfg.resolvedVersion,
    githubRepo: cfg.githubRepo,
    githubRef: cfg.githubRef,
    subdir: cfg.subdir,
    clawhubRef: cfg.clawhubRef,
    clawhubVersion: cfg.clawhubVersion,
    clawhubUrl: cfg.clawhubUrl,
  }
}

/** 注册 install_plugin 到 registry（需 PluginHubService）。 */
export function registerInstallPluginTool(registry: ToolRegistry, hub: PluginHubService): void {
  registry.register(
    {
      ...installPluginTool,
      pluginId: BUILTIN_PLUGIN_ID,
      pluginName: '内置工具',
    },
    createInstallPluginHandler(hub),
  )
}
