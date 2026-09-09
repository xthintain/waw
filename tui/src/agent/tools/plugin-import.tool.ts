// plugin::import：从 Claude / Codex MCP 配置文本批量安装 stdio MCP。
// 复制自 agent-service@8cce5c34 business/tools/import-plugins.tool.ts（fork）。
// 剪除面：
//   1) 无逻辑剪除；import 路径 TUI 化（plugin-hub.js / registry.js / builtin-ids.js / logging/index.js）。
//   2) 文案微调：去掉「单包 npm 安装请用 install_plugin」（TUI v1 无 npm 安装工具），
//      改为引导 tool::search / tool::load 绑定。
// 保留：importPluginsTool 定义（content/source/onExists）、createImportPluginsHandler 原逻辑
//      （summarizeImport 结构、isError 判定）、registerImportPluginsTool 包裹原样。
import type {
  CallToolResult,
  ImportPluginsResult,
  PluginImportSource,
  ToolDefinition,
} from '@waw/shared-types'
import type { PluginHubService } from '../plugin-hub/plugin-hub.js'
import type { ToolHandler, ToolRegistry } from './registry.js'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from './builtin-ids.js'
import { layerLogger } from '../../logging/index.js'

const log = layerLogger('import-plugins', 'tool', 'basic')

export const importPluginsTool: ToolDefinition = {
  name: 'plugin::import',
  description:
    '从 Claude Code（.mcp.json / mcpServers JSON）或 Codex（config.toml 的 [mcp_servers.*]）配置文本导入 stdio MCP 并安装到 Hub。HTTP/SSE 会跳过。导入后可用 tool::search / tool::load 绑定使用。',
  inputSchema: {
    type: 'object',
    properties: {
      content: {
        type: 'string',
        description: '完整配置文本（JSON 或 TOML）',
      },
      source: {
        type: 'string',
        enum: ['auto', 'claude', 'codex'],
        description: '默认 auto：自动识别格式',
      },
      onExists: {
        type: 'string',
        enum: ['skip', 'error', 'replace'],
        description: '同名已安装时：skip（默认）/ error / replace',
      },
    },
    required: ['content'],
  },
  usage:
    '从 Claude Code(.mcp.json) 或 Codex(config.toml) 配置文本导入 stdio MCP 并安装到 Hub。HTTP/SSE 跳过。',
  source: 'builtin',
}

export function createImportPluginsHandler(hub: PluginHubService): ToolHandler {
  return async (args, ctx): Promise<CallToolResult> => {
    const requestId = ctx.requestId
    const content = String(args.content ?? '')
    log.info(
      {
        requestId,
        event: 'plugin.import.start',
        len: content.length,
        source: args.source ?? undefined,
      },
      'plugin::import start',
    )
    const t0 = Date.now()
    if (!content.trim()) {
      return { content: [{ type: 'text', text: 'content is required' }], isError: true }
    }
    const sourceRaw = args.source != null ? String(args.source) : 'auto'
    const source = (
      sourceRaw === 'claude' || sourceRaw === 'codex' || sourceRaw === 'auto' ? sourceRaw : 'auto'
    ) as PluginImportSource
    const onExistsRaw = args.onExists != null ? String(args.onExists) : 'skip'
    const onExists =
      onExistsRaw === 'error' || onExistsRaw === 'replace' || onExistsRaw === 'skip'
        ? onExistsRaw
        : 'skip'

    try {
      const result = await hub.importFromConfig({ content, source, onExists })
      log.info(
        {
          requestId,
          event: 'plugin.import.done',
          ms: Date.now() - t0,
          installed: result.installed.length,
          skipped: result.skipped.length,
          errors: result.errors.length,
        },
        'plugin::import done',
      )
      return {
        content: [{ type: 'text', text: JSON.stringify(summarizeImport(result), null, 2) }],
        isError: result.errors.length > 0 && result.installed.length === 0,
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      log.error(
        { requestId, event: 'plugin.import.failed', ms: Date.now() - t0, err: msg },
        'plugin::import failed',
      )
      return { content: [{ type: 'text', text: msg }], isError: true }
    }
  }
}

function summarizeImport(result: ImportPluginsResult): Record<string, unknown> {
  return {
    detectedSource: result.detectedSource,
    installed: result.installed.map((e) => ({
      id: e.id,
      name: e.name,
      status: e.status,
      statusMessage: e.statusMessage,
      toolCount: e.toolCount,
      tools: e.tools.map((t) => t.name),
    })),
    skipped: result.skipped,
    errors: result.errors,
  }
}

export function registerImportPluginsTool(registry: ToolRegistry, hub: PluginHubService): void {
  registry.register(
    {
      ...importPluginsTool,
      pluginId: BUILTIN_PLUGIN_ID,
      pluginName: BUILTIN_PLUGIN_NAME,
    },
    createImportPluginsHandler(hub),
  )
}
