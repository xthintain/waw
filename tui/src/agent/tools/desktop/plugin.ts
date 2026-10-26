import type { ToolRegistry } from '../../tool-registry.js'
import type { DesktopToolPorts } from '../../desktop-ports/types.js'
import type { PluginServer } from '../../../plugin-hub/types.js'
import { registerToolSearchLoadTools } from '../tool-search-load.js'
import { registerPluginHelpTool } from '../plugin-help.js'
import { jsonResult, textResult } from '../_result.js'
import { runSlashScan } from '../../../plugin/slash-scan-bridge.js'

/** Minimal Codex `[mcp_servers.<id>]` reader — enough for command/args/env. */
function parseCodexToml(
  text: string,
): Record<string, { command?: string; args?: string[]; env?: Record<string, string> }> {
  const out: Record<string, { command?: string; args?: string[]; env?: Record<string, string> }> =
    {}
  let current: string | null = null
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const section = /^\[mcp_servers\.([^\]]+)\]$/.exec(line)
    if (section) {
      current = section[1]!.replace(/^["']|["']$/g, '')
      out[current] = {}
      continue
    }
    if (line.startsWith('[')) {
      current = null
      continue
    }
    if (!current) continue
    const kv = /^([a-zA-Z0-9_]+)\s*=\s*(.+)$/.exec(line)
    if (!kv) continue
    const key = kv[1]!
    const value = kv[2]!.replace(/\s+#.*$/, '').trim()
    if (key === 'command') out[current]!.command = value.replace(/^["']|["']$/g, '')
    else if (key === 'args') {
      const arr = value.match(/^\[(.*)\]$/s)?.[1]
      if (arr !== undefined) {
        out[current]!.args = [...arr.matchAll(/["']([^"']*)["']/g)].map((m) => m[1]!)
      }
    } else if (key === 'env') {
      const body = value.match(/^\{(.*)\}$/s)?.[1]
      if (body !== undefined) {
        const env: Record<string, string> = {}
        for (const m of body.matchAll(/([a-zA-Z0-9_]+)\s*=\s*["']([^"']*)["']/g)) {
          env[m[1]!] = m[2]!
        }
        out[current]!.env = env
      }
    }
  }
  return out
}

function summarize(s: ReturnType<DesktopToolPorts['plugins']['status']>[number]) {
  return {
    id: s.id,
    name: s.name,
    kind: 'mcp',
    status: s.state,
    statusMessage: s.error,
    loaded: s.state === 'active',
    useCount: 0,
    toolCount: s.toolCount,
    tools: [] as string[],
    packageRef: undefined,
    version: undefined,
    resolvedVersion: undefined,
    installPath: undefined,
    readonly: s.origin === 'config',
  }
}

function addNpxServer(ports: DesktopToolPorts, ref: string, name?: string): string {
  const raw = (name || ref)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  // A non-ASCII display name can sanitize to '' — never register an id that
  // cannot be addressed later.
  const id = raw || `mcp-${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`
  ports.plugins.addServer({
    id,
    name: name || ref,
    transport: 'stdio',
    command: 'npx',
    args: ['-y', ref],
    origin: 'import',
  })
  return id
}

export function registerDesktopPluginTools(registry: ToolRegistry, ports: DesktopToolPorts): void {
  const hub = ports.plugins
  registerToolSearchLoadTools((def, handler) => registry.upsert(def, handler), hub)
  registerPluginHelpTool((def, handler) => registry.upsert(def, handler), hub)

  registry.upsert(
    {
      name: 'plugin::list',
      description:
        '列出插件 Hub：含 loaded（进程已激活）/useCount。扩展工具对模型完整可调用需 load_tools；请用 search_tools 搜工具名。',
      inputSchema: { type: 'object', properties: {} },
      usage: '列出插件 Hub：含 loaded/useCount。扩展工具对模型完整可调用需 load_tools。',
      source: 'builtin',
      category: 'plugin',
    },
    // Web returns a bare array of summaries, including each server's tool names.
    async () => {
      const allTools = hub.search('', 1000)
      return jsonResult(
        hub.status().map((s) => ({
          ...summarize(s),
          tools: allTools.filter((t) => t.serverId === s.id).map((t) => t.name),
        })),
      )
    },
  )

  registry.upsert(
    {
      name: 'plugin::search',
      description:
        '搜索 skill/mcp/plugin（已安装 Hub + npm）。可用 loadId 激活已安装插件进程，或 loadRef 安装并激活 npm 包。扩展工具要对本轮模型可调用，请再用 load_tools。',
      inputSchema: {
        type: 'object',
        properties: {
          q: { type: 'string', description: '关键词（名称/描述/包名）' },
          limit: { type: 'number', description: '返回条数，默认 12，最大 30' },
          loadId: { type: 'string', description: '可选：激活已安装插件 id（连接进程）' },
          loadRef: { type: 'string', description: '可选：npm 包名，未安装则本地安装后激活' },
          version: { type: 'string', description: '配合 loadRef 的版本' },
        },
        required: ['q'],
      },
      usage: '搜索 skill/mcp/plugin（已安装 Hub + npm）。可用 loadId 激活、loadRef 安装并激活。',
      source: 'builtin',
      category: 'plugin',
    },
    async (args) => {
      const q = String(args.q ?? '').trim()
      if (!q) return textResult('q is required', true)
      const limit = Math.min(Math.max(1, Number(args.limit ?? 12) || 12), 30)
      const qLower = q.toLowerCase()
      const servers = hub
        .listServers()
        .filter((s) => `${s.id} ${s.name}`.toLowerCase().includes(qLower))
        .slice(0, limit)
        .map((s) => {
          const st = hub.status().find((x) => x.id === s.id)
          return {
            source: 'installed' as const,
            id: s.id,
            name: s.name,
            kind: 'mcp' as const,
            description: undefined,
            packageRef: s.command,
            loaded: st?.state === 'active',
            useCount: 0,
            score: 1,
          }
        })
      const tools = hub.search(q, limit).map((t) => ({
        source: 'installed' as const,
        id: t.name,
        name: t.name,
        kind: 'tool' as const,
        description: t.brief,
        packageRef: undefined,
        loaded: false,
        useCount: 0,
        score: 1,
      }))
      let loaded:
        | { id: string; name: string; loaded: boolean; toolCount: number; tools: string[] }
        | undefined
      const loadId = String(args.loadId ?? '').trim()
      if (loadId) {
        const server = hub.listServers().find((s) => s.id === loadId)
        if (!server)
          return jsonResult(
            { query: q, hits: [...servers, ...tools], error: `unknown plugin: ${loadId}` },
            true,
          )
        await hub.reload(loadId)
        const st = hub.status().find((s) => s.id === loadId)
        loaded = {
          id: loadId,
          name: server.name,
          loaded: st?.state === 'active',
          toolCount: st?.toolCount ?? 0,
          tools: [],
        }
      }
      const loadRef = String(args.loadRef ?? '').trim()
      if (loadRef) {
        const id = addNpxServer(
          ports,
          args.version ? `${loadRef}@${String(args.version)}` : loadRef,
          loadRef,
        )
        await hub.reload(id)
        const st = hub.status().find((s) => s.id === id)
        loaded = {
          id,
          name: loadRef,
          loaded: st?.state === 'active',
          toolCount: st?.toolCount ?? 0,
          tools: [],
        }
      }
      return jsonResult({ query: q, hits: [...servers, ...tools], loaded })
    },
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
      name: 'plugin::reload',
      description:
        '重新加载插件：传入 id 则重载单个（npm 包会 ensure 本地安装）；不传 id 则重载全部。',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '可选；省略则 reload all' },
        },
      },
      usage: '重新加载插件：传 id 重载单个，不传重载全部。',
      source: 'builtin',
      category: 'plugin',
    },
    async (args) => {
      const id = String(args.id ?? '').trim()
      if (id) return jsonResult(await hub.reload(id))
      const results: Array<{ id: string; ok: boolean; reason?: string }> = []
      for (const server of hub.listServers()) {
        const r = await hub.reload(server.id)
        results.push({ id: server.id, ...r })
      }
      return jsonResult({ ok: results.every((r) => r.ok), results })
    },
  )

  registry.upsert(
    {
      name: 'plugin::uninstall',
      description:
        '删除插件：断开 MCP、移除 Hub 元数据，并删除项目本地 data/plugins/<id> 安装目录。',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '插件 id' },
        },
        required: ['id'],
      },
      usage: '删除插件：断开 MCP、移除 Hub 元数据并删除本地安装目录。',
      source: 'builtin',
      category: 'plugin',
    },
    async (args) => {
      const id = String(args.id ?? '').trim()
      if (!id) return textResult('id is required', true)
      const r = hub.removeServer(id)
      return r.ok
        ? jsonResult({ ok: true, removed: id })
        : textResult(r.reason ?? 'remove failed', true)
    },
  )

  registry.upsert(
    {
      name: 'plugin::configure',
      description:
        '更新已安装插件配置：可改 name、description、env、version（version 变更会触发本地重装）。不可改内置/env 只读项。',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '插件 id（list_plugins 返回）' },
          name: { type: 'string' },
          description: { type: 'string' },
          version: { type: 'string', description: 'npm 版本；变更则重装到 data/plugins/<id>' },
          env: {
            type: 'object',
            description: '合并写入 MCP env（字符串键值）',
            additionalProperties: { type: 'string' },
          },
          // Desktop extension: the hub's on/off switch.
          enabled: { type: 'boolean', description: 'desktop 扩展：启用/停用该插件服务器' },
        },
        required: ['id'],
      },
      usage: '更新已安装插件配置：可改 name/description/env/version；desktop 额外支持 enabled。',
      source: 'builtin',
      category: 'plugin',
    },
    async (args) => {
      const id = String(args.id ?? '').trim()
      if (!id) return textResult('id is required', true)
      const server = hub.listServers().find((s) => s.id === id)
      if (!server) return textResult(`unknown plugin: ${id}`, true)
      if (typeof args.enabled === 'boolean') hub.setEnabled(id, args.enabled)
      const env =
        args.env && typeof args.env === 'object' ? (args.env as Record<string, unknown>) : null
      const name = typeof args.name === 'string' && args.name.trim() ? args.name.trim() : undefined
      const version = typeof args.version === 'string' ? args.version.trim() : ''
      let nextArgs = server.args
      const notes: string[] = []
      if (version) {
        const pkg = (server.args ?? []).find((a) => !a.startsWith('-')) ?? ''
        if (server.command === 'npx' && pkg) {
          nextArgs = ['-y', `${pkg.replace(/@[^/]+$/, '')}@${version}`]
        } else {
          notes.push('version only applies to npx-based servers')
        }
      }
      if (typeof args.description === 'string') {
        notes.push('desktop hub does not persist a plugin description')
      }
      if (env || name || version) {
        const next: PluginServer = {
          ...server,
          ...(name ? { name } : {}),
          ...(nextArgs ? { args: nextArgs } : {}),
          ...(env
            ? {
                env: {
                  ...(server.env ?? {}),
                  ...Object.fromEntries(
                    Object.entries(env)
                      .filter(([, v]) => typeof v === 'string')
                      .map(([k, v]) => [k, String(v)]),
                  ),
                },
              }
            : {}),
        }
        hub.addServer(next)
      }
      const st = hub.status().find((s) => s.id === id)
      return jsonResult({
        ok: true,
        id,
        name: st?.name,
        enabled: st?.enabled,
        env: hub.listServers().find((s) => s.id === id)?.env,
        ...(notes.length ? { notes } : {}),
      })
    },
  )

  registry.upsert(
    {
      name: 'plugin::install',
      description:
        '从 npm 安装 MCP 插件到项目本地（data/plugins/<id>）并写入 Hub 元数据；安装成功后工具自动注册。参数 ref 为 npm 包名（如 browser-use-mcp、@scope/pkg）。可用 list_plugins / configure_plugin / reload_plugin / uninstall_plugin 管理。',
      inputSchema: {
        type: 'object',
        properties: {
          ref: { type: 'string', description: 'npm 包名' },
          name: { type: 'string', description: 'Hub 中显示名称（可选，默认从包名推导）' },
          version: { type: 'string', description: '版本号（可选）' },
          pluginDescription: { type: 'string', description: 'Hub 中显示的插件说明（可选）' },
        },
        required: ['ref'],
      },
      usage:
        '从 npm 安装 MCP 插件（desktop：以 npx -y 声明为 stdio 服务器）并写入 Hub 元数据；安装成功后工具自动注册。',
      source: 'builtin',
      category: 'plugin',
    },
    async (args) => {
      const ref = String(args.ref ?? '').trim()
      if (!ref) return textResult('ref is required', true)
      const version = String(args.version ?? '').trim()
      const id = addNpxServer(
        ports,
        version ? `${ref}@${version}` : ref,
        typeof args.name === 'string' ? args.name : undefined,
      )
      // "Installed" means the server is declared AND started, so its tools are
      // actually registered. addServer alone leaves it idle.
      await hub.reload(id)
      const st = hub.status().find((s) => s.id === id)
      return jsonResult({
        ok: true,
        id,
        name: st?.name ?? ref,
        packageRef: version ? `${ref}@${version}` : ref,
        status: st?.state ?? 'idle',
      })
    },
  )

  registry.upsert(
    {
      name: 'plugin::import',
      description:
        '从 Claude Code（.mcp.json / mcpServers JSON）或 Codex（config.toml 的 [mcp_servers.*]）配置文本导入 stdio MCP 并安装到 Hub。HTTP/SSE 会跳过。单包 npm 安装请用 install_plugin。',
      inputSchema: {
        type: 'object',
        properties: {
          content: { type: 'string', description: '完整配置文本（JSON 或 TOML）' },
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
      category: 'plugin',
    },
    async (args) => {
      const content = String(args.content ?? '')
      if (!content.trim()) return textResult('content is required', true)
      const source = String(args.source ?? 'auto')
      const onExistsRaw = String(args.onExists ?? 'skip').trim()
      const onExists = ['skip', 'error', 'replace'].includes(onExistsRaw) ? onExistsRaw : 'skip'
      let servers: Record<
        string,
        { command?: string; args?: string[]; env?: Record<string, string> }
      > = {}
      try {
        if (source === 'codex' || (source === 'auto' && !content.trimStart().startsWith('{'))) {
          servers = parseCodexToml(content)
        } else {
          const parsed = JSON.parse(content) as {
            mcpServers?: Record<
              string,
              { command?: string; args?: string[]; env?: Record<string, string> }
            >
          }
          servers = parsed.mcpServers ?? {}
        }
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true)
      }
      const imported: string[] = []
      const skipped: Array<{ id: string; reason: string }> = []
      for (const [id, cfg] of Object.entries(servers)) {
        if (!cfg.command) {
          skipped.push({ id, reason: 'not a stdio server (missing command)' })
          continue
        }
        const exists = hub.listServers().some((s) => s.id === id)
        if (exists) {
          if (onExists === 'skip') {
            skipped.push({ id, reason: 'already exists' })
            continue
          }
          if (onExists === 'error') {
            skipped.push({ id, reason: 'already exists (onExists=error)' })
            continue
          }
          hub.removeServer(id)
        }
        hub.addServer({
          id,
          name: id,
          transport: 'stdio',
          command: cfg.command,
          args: cfg.args ?? [],
          ...(cfg.env ? { env: cfg.env } : {}),
          origin: 'import',
        })
        imported.push(id)
      }
      return jsonResult({ ok: skipped.length === 0, imported, skipped })
    },
  )
}
