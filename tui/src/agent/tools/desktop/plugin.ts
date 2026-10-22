import type { ToolRegistry } from '../../tool-registry.js'
import type { DesktopToolPorts } from '../../desktop-ports/types.js'
import { registerToolSearchLoadTools } from '../tool-search-load.js'
import { registerPluginHelpTool } from '../plugin-help.js'
import { jsonResult, textResult } from '../_result.js'
import { runSlashScan } from '../../../plugin/slash-scan-bridge.js'

export function registerDesktopPluginTools(registry: ToolRegistry, ports: DesktopToolPorts): void {
  const hub = ports.plugins
  registerToolSearchLoadTools((def, handler) => registry.upsert(def, handler), hub)
  registerPluginHelpTool((def, handler) => registry.upsert(def, handler), hub)

  registry.upsert(
    {
      name: 'plugin::list',
      description: '列出插件 Hub 服务器状态。',
      inputSchema: { type: 'object', properties: {} },
      source: 'builtin',
      category: 'plugin',
    },
    async () => jsonResult({ count: hub.status().length, servers: hub.status() }),
  )

  registry.upsert(
    {
      name: 'plugin::search',
      description: '搜索已声明插件与可加载扩展工具。',
      inputSchema: {
        type: 'object',
        properties: { query: { type: 'string' }, limit: { type: 'number' } },
      },
      source: 'builtin',
      category: 'plugin',
    },
    async (args) => {
      const q = String(args.query ?? '')
      const limit = typeof args.limit === 'number' ? args.limit : 20
      const tools = hub.search(q, limit)
      const servers = hub.listServers().filter((s) => {
        const hay = `${s.id} ${s.name ?? ''}`.toLowerCase()
        return !q || hay.includes(q.toLowerCase())
      })
      return jsonResult({ query: q, tools, servers })
    },
  )

  registry.upsert(
    {
      name: 'plugin::reload',
      description: '重载指定插件服务器连接。',
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
      },
      source: 'builtin',
      category: 'plugin',
    },
    async (args) => jsonResult(await hub.reload(String(args.id ?? ''))),
  )

  registry.upsert(
    {
      name: 'slash::scan',
      description:
        '重新检测已加载插件是否导出 slash 命令，并返回可注册的名字。桌面启动时已检测一次；改了插件文件后再调这个。',
      inputSchema: { type: 'object', properties: {} },
      source: 'builtin',
      category: 'plugin',
    },
    async () => jsonResult(await runSlashScan()),
  )

  registry.upsert(
    {
      name: 'plugin::uninstall',
      description: '移除非 config 声明的插件服务器。',
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
      },
      source: 'builtin',
      category: 'plugin',
    },
    async (args) => jsonResult(hub.removeServer(String(args.id ?? ''))),
  )

  registry.upsert(
    {
      name: 'plugin::configure',
      description: '启用/禁用插件服务器。',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          enabled: { type: 'boolean' },
        },
        required: ['id'],
      },
      source: 'builtin',
      category: 'plugin',
    },
    async (args) => {
      const id = String(args.id ?? '')
      const enabled = args.enabled !== false
      hub.setEnabled(id, enabled)
      return jsonResult({ ok: true, id, enabled })
    },
  )

  registry.upsert(
    {
      name: 'plugin::install',
      description: '安装插件（desktop：请用 addServer / 配置文件；此处接受声明式 payload）。',
      inputSchema: {
        type: 'object',
        properties: { server: { type: 'object' } },
      },
      source: 'builtin',
      category: 'plugin',
    },
    async (args) => {
      const server = args.server as { id?: string; name?: string; command?: string } | undefined
      if (!server?.id) {
        return textResult(
          '传 server:{id,command,...} 或在 ~/.waw/tui/config.json 声明 plugins.servers',
          true,
        )
      }
      hub.addServer({
        id: server.id,
        name: server.name ?? server.id,
        transport: 'stdio',
        command: server.command ?? 'npx',
        args: [],
        origin: 'import',
      })
      return jsonResult({ ok: true, id: server.id })
    },
  )

  registry.upsert(
    {
      name: 'plugin::import',
      description: '从 MCP 配置文本导入插件（desktop：解析后 addServer）。',
      inputSchema: {
        type: 'object',
        properties: { text: { type: 'string' }, config: { type: 'string' } },
      },
      source: 'builtin',
      category: 'plugin',
    },
    async (args) => {
      const text = String(args.text ?? args.config ?? '')
      if (!text.trim()) return textResult('text/config required', true)
      try {
        const parsed = JSON.parse(text) as {
          mcpServers?: Record<string, { command?: string; args?: string[] }>
        }
        const servers = parsed.mcpServers ?? {}
        const ids: string[] = []
        for (const [id, cfg] of Object.entries(servers)) {
          hub.addServer({
            id,
            name: id,
            transport: 'stdio',
            command: cfg.command ?? 'npx',
            args: cfg.args ?? [],
            origin: 'import',
          })
          ids.push(id)
        }
        return jsonResult({ ok: true, imported: ids })
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true)
      }
    },
  )
}
