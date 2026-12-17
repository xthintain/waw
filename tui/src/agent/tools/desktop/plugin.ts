import { join } from 'node:path'
import type { ToolRegistry } from '../../tool-registry.js'
import type { DesktopToolPorts } from '../../desktop-ports/types.js'
import type { PluginServer } from '../../../plugin-hub/types.js'
import {
  classifySkillRef,
  installSkill,
  removeSkillDir,
  searchSkillMarket,
} from '../../../plugin-hub/skill-book/index.js'
import type { SkillMarketSearchResult } from '../../../plugin-hub/skill-book/index.js'
import { registerToolSearchLoadTools } from '../tool-search-load.js'
import type { OnDemandCatalog } from '../tool-search-load.js'
import { registerPluginHelpTool } from '../plugin-help.js'
import { jsonResult, textResult } from '../_result.js'
import { toolConfirmRequiredResult } from '../../approval.js'
import { runSlashScan } from '../../../plugin/slash-scan-bridge.js'

function safePromptValue(value: string): string {
  // eslint-disable-next-line no-control-regex -- rejecting control bytes IS the point
  return value.replace(/[\r\n\u0000-\u001F\u007F]+/g, ' ').trim()
}

function validateStdioServer(
  command: unknown,
  args: unknown,
  env: unknown,
):
  | { ok: true; command: string; args: string[]; env?: Record<string, string> }
  | { ok: false; reason: string } {
  if (typeof command !== 'string' || !command.trim()) {
    return { ok: false, reason: 'not a stdio server (missing command)' }
  }
  // eslint-disable-next-line no-control-regex -- rejecting control bytes IS the point
  if (/[\u0000-\u001F\u007F]/.test(command)) {
    return { ok: false, reason: 'invalid command: control characters are not allowed' }
  }
  const commandValue = command.trim()
  if (!Array.isArray(args))
    return { ok: false, reason: 'invalid args: must be an array of strings' }
  if (args.some((arg) => typeof arg !== 'string')) {
    return { ok: false, reason: 'invalid args: must be an array of strings' }
  }
  // eslint-disable-next-line no-control-regex -- rejecting control bytes IS the point
  if (args.some((arg) => /[\u0000-\u001F\u007F]/.test(arg as string))) {
    return { ok: false, reason: 'invalid args: control characters are not allowed' }
  }
  let envValue: Record<string, string> | undefined
  if (env !== undefined) {
    if (!env || typeof env !== 'object' || Array.isArray(env)) {
      return { ok: false, reason: 'invalid env: must be a string map' }
    }
    const entries = Object.entries(env as Record<string, unknown>)
    if (entries.some(([, value]) => typeof value !== 'string')) {
      return { ok: false, reason: 'invalid env: must be a string map' }
    }
    envValue = Object.fromEntries(entries.map(([key, value]) => [key, String(value)]))
  }
  return {
    ok: true,
    command: commandValue,
    args: args as string[],
    ...(envValue ? { env: envValue } : {}),
  }
}

function npxPreview(ref: string, version: string): { command: string; args: string[] } {
  const pkg = version ? `${ref}@${version}` : ref
  return { command: 'npx', args: ['-y', pkg] }
}

function installConfirmPrompt(
  kind: string,
  ref: string,
  version: string,
  subdir: string,
  skillsDir: string,
): string {
  if (kind === 'npm') {
    const preview = npxPreview(ref, version)
    return (
      `Install and load an npm plugin into the tool hub?\n\n` +
      `package: ${safePromptValue(preview.args[1] ?? ref)}\n` +
      `command: ${preview.command}\n` +
      `args: ${preview.args.join(' ')}\n\n` +
      'The plugin runs as a local stdio process with your user privileges.'
    )
  }
  const lines = [
    `Install a ${kind} skill book?`,
    '',
    `source: ${safePromptValue(kind)}`,
    `ref: ${safePromptValue(ref)}`,
    ...(version ? [`version: ${safePromptValue(version)}`] : []),
    ...(subdir ? [`subdir: ${safePromptValue(subdir)}`] : []),
    `install root: ${safePromptValue(skillsDir)}`,
    '',
    'The book is downloaded into the skills directory and registered in the plugin hub.',
  ]
  return lines.join('\n')
}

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

function summarize(
  s: ReturnType<DesktopToolPorts['plugins']['status']>[number],
  skillsDir: string,
) {
  const isBook = s.transport === 'file'
  return {
    id: s.id,
    name: s.name,
    kind: isBook ? 'skill' : 'mcp',
    status: s.state,
    statusMessage: s.error,
    loaded: s.state === 'active',
    useCount: 0,
    toolCount: s.toolCount,
    tools: [] as string[],
    description: s.skill?.description,
    source: s.skill?.source,
    ref: s.skill?.ref,
    files: s.skill?.files?.length,
    packageRef: undefined,
    version: s.skill?.version,
    resolvedVersion: undefined,
    installPath: isBook ? join(skillsDir, s.id) : undefined,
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
  // Never let an npm declaration take over an installed skill's id: `addServer`
  // would replace the declaration while the book stays on disk, leaving a skill
  // row pointing at files it no longer describes.
  if (ports.plugins.listServers().some((s) => s.id === id && s.transport === 'file')) {
    throw new Error(`id "${id}" 已被已安装的 skill 占用；请用 name 参数换一个 id`)
  }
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

export function registerDesktopPluginTools(
  registry: ToolRegistry,
  ports: DesktopToolPorts,
  onDemand?: OnDemandCatalog,
): void {
  const hub = ports.plugins
  registerToolSearchLoadTools((def, handler) => registry.upsert(def, handler), hub, onDemand)
  registerPluginHelpTool((def, handler) => registry.upsert(def, handler), hub)

  registry.upsert(
    {
      name: 'plugin::list',
      description:
        '列出插件 Hub：含 loaded（进程已激活）/useCount。扩展工具对模型完整可调用需 tool::load；请用 tool::search 搜工具名。',
      inputSchema: { type: 'object', properties: {} },
      usage: '想确认装了哪些插件、进程里哪些已激活时看这个；要找可调用的工具名用 tool::search。',
      source: 'builtin',
      category: 'plugin',
    },
    // Web returns a bare array of summaries, including each server's tool names.
    async () => {
      const allTools = hub.search('', 1000)
      return jsonResult(
        hub.status().map((s) => ({
          ...summarize(s, ports.config.skillsDir),
          tools: allTools.filter((t) => t.serverId === s.id).map((t) => t.name),
        })),
      )
    },
  )

  registry.upsert(
    {
      name: 'plugin::search',
      description:
        '搜索 skill/mcp/plugin：默认搜已安装 Hub + 工具名；source=github|clawhub 时搜远端 skill 市场（装 skill 用 plugin::install）。可用 loadId 激活已安装插件进程，或 loadRef 安装并激活 npm 包。扩展工具要对本轮模型可调用，请再用 load_tools。',
      inputSchema: {
        type: 'object',
        properties: {
          q: { type: 'string', description: '关键词（名称/描述/包名）' },
          limit: { type: 'number', description: '返回条数，默认 12，最大 30' },
          source: {
            type: 'string',
            enum: ['auto', 'github', 'clawhub'],
            description: '默认 auto：只搜本地；github/clawhub：另搜远端 skill 市场',
          },
          loadId: { type: 'string', description: '可选：激活已安装插件 id（连接进程）' },
          loadRef: { type: 'string', description: '可选：npm 包名，未安装则本地安装后激活' },
          version: { type: 'string', description: '配合 loadRef 的版本' },
        },
        required: ['q'],
      },
      usage:
        '搜索 skill/mcp/plugin（已安装 Hub + 工具名）；source=github|clawhub 搜远端 skill 市场。可用 loadId 激活、loadRef 安装并激活。',
      source: 'builtin',
      category: 'plugin',
    },
    async (args, ctx) => {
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
      // The market is opt-in: `auto` stays local so a model searching for a tool
      // cannot spend GitHub's small anonymous quota by accident.
      const source = String(args.source ?? 'auto')
        .trim()
        .toLowerCase()
      let market: SkillMarketSearchResult | undefined
      if (source === 'github' || source === 'clawhub') {
        market = await searchSkillMarket({ q, sources: [source], limit })
      }
      const marketHits = (market?.hits ?? []).map((h) => ({
        source: h.source,
        id: h.installRef,
        name: h.name,
        kind: 'skill' as const,
        description: h.description,
        packageRef: h.installRef,
        version: h.version,
        stars: h.stars,
        url: h.url,
        loaded: false,
        useCount: 0,
        score: 1,
      }))
      let loaded:
        | { id: string; name: string; loaded: boolean; toolCount: number; tools: string[] }
        | undefined
      const loadId = String(args.loadId ?? '').trim()
      const loadRef = String(args.loadRef ?? '').trim()
      if ((loadId || loadRef) && !ctx.confirmApproved) {
        const lines: string[] = []
        if (loadId) {
          const server = hub.listServers().find((s) => s.id === loadId)
          lines.push(
            `Load already-installed plugin "${safePromptValue(loadId)}"?`,
            ...(server
              ? [
                  `command: ${safePromptValue(server.command ?? '')}`,
                  `args: ${(server.args ?? []).map(safePromptValue).join(' ')}`,
                ]
              : []),
          )
        }
        if (loadRef) {
          const preview = npxPreview(loadRef, String(args.version ?? '').trim())
          lines.push(
            `Install and load npm plugin "${safePromptValue(loadRef)}"?`,
            `command: ${preview.command}`,
            `args: ${preview.args.map(safePromptValue).join(' ')}`,
          )
        }
        lines.push('The plugin runs as a local stdio process with your user privileges.')
        return toolConfirmRequiredResult('plugin::search', lines.join('\n'))
      }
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
      if (loadRef) {
        let id: string
        try {
          id = addNpxServer(
            ports,
            args.version ? `${loadRef}@${String(args.version)}` : loadRef,
            loadRef,
          )
        } catch (err) {
          return textResult(err instanceof Error ? err.message : String(err), true)
        }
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
      return jsonResult({
        query: q,
        hits: [...servers, ...tools, ...marketHits],
        loaded,
        ...(market?.errors ? { errors: market.errors } : {}),
        ...(market?.rateLimited ? { rateLimited: true } : {}),
      })
    },
  )

  registry.upsert(
    {
      name: 'slash::scan',
      description:
        '重新检测已加载插件是否导出 slash 命令，并返回可注册的名字。桌面启动时已检测一次；改了插件文件后再调这个。',
      inputSchema: { type: 'object', properties: {} },
      usage: '插件文件改动后重新检测 slash 命令；平时不必调（桌面启动已扫过一次）。',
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
        '删除插件：断开 MCP、移除 Hub 元数据；skill 书还会删除 ~/.waw/tui/skills/<id> 目录。',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '插件 id' },
        },
        required: ['id'],
      },
      usage: '删除插件：断开 MCP、移除 Hub 元数据；skill 书连同目录一起删除。',
      source: 'builtin',
      category: 'plugin',
    },
    async (args) => {
      const id = String(args.id ?? '').trim()
      if (!id) return textResult('id is required', true)
      const server = hub.listServers().find((s) => s.id === id)
      const r = hub.removeServer(id)
      if (!r.ok) return textResult(r.reason ?? 'remove failed', true)
      if (server?.transport !== 'file') return jsonResult({ ok: true, removed: id })
      try {
        return jsonResult({
          ok: true,
          removed: id,
          directoryRemoved: removeSkillDir(id, ports.config.skillsDir),
        })
      } catch (err) {
        // The row is already gone, so report the partial result instead of
        // pretending the removal failed and leaving the model to retry blindly.
        return jsonResult({
          ok: true,
          removed: id,
          directoryRemoved: false,
          warning: err instanceof Error ? err.message : String(err),
        })
      }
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
        '安装插件或 skill 书。npm 包（如 browser-use-mcp、@scope/pkg）→ 装成 MCP 插件；GitHub（owner/repo[/subdir][@ref]）或 ClawHub（clawhub:owner/slug）→ 装成 skill 书（~/.waw/tui/skills/<id>，不是工具，用 skill::read 读）。source 默认 auto 自动判断。',
      inputSchema: {
        type: 'object',
        properties: {
          ref: {
            type: 'string',
            description:
              'npm 包名；或 GitHub owner/repo[/subdir][@ref]；或 ClawHub clawhub:owner/slug',
          },
          source: {
            type: 'string',
            enum: ['auto', 'npm', 'github', 'clawhub'],
            description: '默认 auto：按 ref 形态判断',
          },
          name: { type: 'string', description: '显示名称 / skill id 的来源（可选）' },
          version: {
            type: 'string',
            description: 'npm 版本；GitHub 分支/tag/SHA；ClawHub 版本',
          },
          subdir: {
            type: 'string',
            description: 'GitHub 仓库内的 skill 目录（可选，省略则自动定位）',
          },
          description: { type: 'string', description: 'Hub 中显示的说明（可选）' },
          pluginDescription: { type: 'string', description: 'description 的旧名（兼容）' },
        },
        required: ['ref'],
      },
      usage:
        '安装插件或 skill 书：npm 包 → MCP 插件；GitHub/ClawHub → skill 书（用 skill::read 读）。',
      source: 'builtin',
      category: 'plugin',
    },
    async (args, ctx) => {
      const ref = String(args.ref ?? '').trim()
      if (!ref) return textResult('ref is required', true)
      const version = String(args.version ?? '').trim()
      const requested = String(args.source ?? 'auto')
        .trim()
        .toLowerCase()
      const kind =
        requested === 'npm' || requested === 'github' || requested === 'clawhub'
          ? requested
          : classifySkillRef(ref)
      const subdir = typeof args.subdir === 'string' ? args.subdir.trim() : ''
      if (!ctx.confirmApproved) {
        return toolConfirmRequiredResult(
          'plugin::install',
          installConfirmPrompt(kind, ref, version, subdir, ports.config.skillsDir),
        )
      }

      if (kind !== 'npm') {
        const name = typeof args.name === 'string' ? args.name.trim() : ''
        const description =
          (typeof args.description === 'string' ? args.description : '') ||
          (typeof args.pluginDescription === 'string' ? args.pluginDescription : '')
        try {
          const installed = await installSkill(
            { hub, skillsDir: ports.config.skillsDir },
            {
              source: kind,
              ref,
              ...(version ? { version } : {}),
              ...(subdir ? { subdir } : {}),
              ...(name ? { name } : {}),
              ...(description.trim() ? { description: description.trim() } : {}),
            },
          )
          // Installing a book is the whole lifecycle: there is no process to
          // start, and `addServer` persists the declaration for the next boot.
          hub.addServer(installed.server)
          return jsonResult(installed.result)
        } catch (err) {
          return textResult(err instanceof Error ? err.message : String(err), true)
        }
      }

      let id: string
      try {
        id = addNpxServer(
          ports,
          version ? `${ref}@${version}` : ref,
          typeof args.name === 'string' ? args.name : undefined,
        )
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true)
      }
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
    async (args, ctx) => {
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
      const skipped: Array<{ id: string; reason: string }> = []
      const planned: Array<{
        id: string
        command: string
        args: string[]
        env?: Record<string, string>
        replace: boolean
      }> = []
      for (const [id, cfg] of Object.entries(servers)) {
        if (!cfg || typeof cfg !== 'object') {
          skipped.push({ id, reason: 'invalid server entry' })
          continue
        }
        const validated = validateStdioServer(cfg.command, cfg.args ?? [], cfg.env)
        if (!validated.ok) {
          skipped.push({ id, reason: validated.reason })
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
        }
        planned.push({
          id,
          command: validated.command,
          args: validated.args,
          ...(validated.env ? { env: validated.env } : {}),
          replace: exists,
        })
      }
      if (planned.length > 0 && !ctx.confirmApproved) {
        const lines = [
          `Import and register ${planned.length} stdio MCP server(s) into the tool hub?`,
          '',
        ]
        for (const item of planned) {
          lines.push(
            `id: ${safePromptValue(item.id)}`,
            `command: ${safePromptValue(item.command)}`,
            `args: ${item.args.map(safePromptValue).join(' ')}`,
            ...(item.env
              ? [`env keys: ${Object.keys(item.env).map(safePromptValue).join(', ')}`]
              : []),
            '',
          )
        }
        lines.push('Imported servers run as local stdio processes with your user privileges.')
        return toolConfirmRequiredResult('plugin::import', lines.join('\n'))
      }
      const imported: string[] = []
      for (const item of planned) {
        if (item.replace) hub.removeServer(item.id)
        hub.addServer({
          id: item.id,
          name: item.id,
          transport: 'stdio',
          command: item.command,
          args: item.args,
          ...(item.env ? { env: item.env } : {}),
          origin: 'import',
        })
        imported.push(item.id)
      }
      return jsonResult({ ok: skipped.length === 0, imported, skipped })
    },
  )
}
