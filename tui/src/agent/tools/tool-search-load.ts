/**
 * `tool::search` and `tool::load` — the two BUILT-IN tools that reach the rest.
 *
 * Built-in on purpose: if reaching another tool required another tool, nothing
 * could ever be reached — and a mechanism that failed to start would take the
 * whole discovery path with it.
 *
 * The search/load split is a context budget, not ceremony. `search` is cheap and
 * returns one-line briefs; `load` is deliberate and returns full schemas. A
 * design without the split either floods the context on every lookup or leaves
 * tools undiscoverable.
 *
 * Two catalogues sit behind it:
 *   - the plugin hub (MCP servers, plugin `api.tools`) — unchanged;
 *   - the desktop's ON-DEMAND built-ins (spec, workflow, memory, …), which are
 *     already registered in-process. They need no server or connection: load
 *     returns their schema and admits the name to the conversation, after which
 *     they behave exactly like the always-advertised ones.
 */
import type { CallToolResult, ToolDefinition, ToolHandler } from '../types.js'
import type { PluginHub } from '../../plugin-hub/hub.js'

export const TOOL_SEARCH_NAME = 'tool::search'
export const TOOL_LOAD_NAME = 'tool::load'

const DEFAULT_LIMIT = 20
const MAX_LIMIT = 50

/** Counts and caps belong to the catalogue, so search cannot flood a turn. */
function searchLimit(raw: unknown): number {
  const n = raw === undefined ? DEFAULT_LIMIT : Number(raw)
  return Number.isFinite(n) && n > 0 ? Math.min(n, MAX_LIMIT) : DEFAULT_LIMIT
}

/**
 * The on-demand half, as the search/load handlers need it.
 *
 * Structural rather than the concrete RunToolSurface: this file owns the flow,
 * not the desktop policy, and a built-in-only session passes nothing.
 */
export interface OnDemandCatalog {
  /** Does this name resolve to an in-process registered tool (loose spellings ok)? */
  hasRegistered(name: string): boolean
  onDemandBriefs(q: string, limit?: number): Array<{ name: string; brief: string }>
  onDemandDefinitions(names: string[]): {
    loaded: ToolDefinition[]
    skipped: Array<{ name: string; reason: string }>
  }
}

function searchDefinition(withOnDemand: boolean): ToolDefinition {
  return {
    name: TOOL_SEARCH_NAME,
    description: withOnDemand
      ? '搜索可用的扩展工具（按需加载的内置包 / 插件 / MCP），返回名称与一句话说明。找到后需 tool::load 加载详情才能真正调用。'
      : '搜索可用的外部工具（插件 / MCP 提供），返回名称与一句话说明。不含内置工具——内置工具始终直接可用。找到后需 tool::load 加载详情才能真正调用。',
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string', description: '关键词（工具名或描述）' },
        limit: {
          type: 'number',
          description: `返回条数，默认 ${DEFAULT_LIMIT}，最大 ${MAX_LIMIT}`,
        },
      },
      required: ['q'],
    },
    usage: '搜索扩展工具摘要；要调用请先 tool::load。',
    source: 'builtin',
  }
}

function loadDefinition(withOnDemand: boolean): ToolDefinition {
  return {
    name: TOOL_LOAD_NAME,
    description: withOnDemand
      ? '把扩展工具的完整定义加载进本轮上下文（按需加载的内置包 / 插件 / MCP），加载后可直接 function-call。传 name 或 names。'
      : '把外部工具的完整定义加载进本轮上下文，加载后可直接 function-call。不含内置工具（内置始终可用）。传 name 或 names。',
    inputSchema: {
      type: 'object',
      properties: {
        names: { type: 'array', items: { type: 'string' }, description: '要加载的工具名列表' },
        name: { type: 'string', description: '单个工具名（与 names 合并）' },
      },
    },
    usage: '加载扩展工具详情并使其可调用。',
    source: 'builtin',
  }
}

/** One text result. */
const text = (t: string): CallToolResult => ({ content: [{ type: 'text', text: t }] })

/** `name` and `names` are both accepted; merge and de-duplicate. */
function collectNames(args: Record<string, unknown>): string[] {
  const out: string[] = []
  if (typeof args.name === 'string' && args.name.trim()) out.push(args.name.trim())
  if (Array.isArray(args.names)) {
    for (const n of args.names) if (typeof n === 'string' && n.trim()) out.push(n.trim())
  }
  return [...new Set(out)]
}

/** What one loaded definition looks like in the result the model reads. */
interface LoadedRow {
  name: string
  description?: string
  /** The built-in's own "when to use it" note; external tools do not carry one. */
  usage?: string
  inputSchema: ToolDefinition['inputSchema']
  serverName: string
}

export function createToolSearchHandler(hub: PluginHub, onDemand?: OnDemandCatalog): ToolHandler {
  return async (args): Promise<CallToolResult> => {
    const q = String(args.q ?? '').trim()
    if (!q) return { ...text('q is required'), isError: true }
    const limit = searchLimit(args.limit)
    let hubHits: Array<{ name: string; brief: string; serverName: string }> = []
    let hubError = ''
    try {
      // Hub first: it is the older catalogue and its order is use-ranked.
      hubHits = hub.search(q, limit)
    } catch (err) {
      hubError = err instanceof Error ? err.message : String(err)
    }
    // A broken hub is exactly when the built-in extensions matter most
    // (`host::restart` is how a bad plugin ecosystem gets replaced), so the
    // builtin catalogue still answers. Without one there is nothing to report.
    if (hubError && !onDemand) {
      return { ...text(`tool::search failed: ${hubError}`), isError: true }
    }
    try {
      const remaining = Math.max(0, limit - hubHits.length)
      const builtin = onDemand && remaining > 0 ? onDemand.onDemandBriefs(q, remaining) : []
      return text(
        JSON.stringify(
          {
            query: q,
            count: hubHits.length + builtin.length,
            hits: [
              ...hubHits.map((h) => ({
                name: h.name,
                brief: h.brief,
                source: 'plugin',
                serverName: h.serverName,
              })),
              ...builtin.map((h) => ({ name: h.name, brief: h.brief, source: 'builtin' })),
            ],
            ...(hubError ? { hubError } : {}),
            hint: '用 tool::load 加载其中某个工具后，才能 function-call 调用它。',
          },
          null,
          2,
        ),
      )
    } catch (err) {
      // A broken catalogue must not abort the turn — hand the model an error
      // result it can react to.
      return {
        ...text(`tool::search failed: ${err instanceof Error ? err.message : String(err)}`),
        isError: true,
      }
    }
  }
}

export function createToolLoadHandler(hub: PluginHub, onDemand?: OnDemandCatalog): ToolHandler {
  return async (args, ctx): Promise<CallToolResult> => {
    const names = collectNames(args)
    if (names.length === 0) {
      return { ...text('name or names is required'), isError: true }
    }
    const loaded: LoadedRow[] = []
    const skipped: Array<{ name: string; reason: string }> = []
    try {
      // An in-process name goes to the built-in catalogue, everything else to
      // the hub. The partition resolves loose spellings, so a wire-rewritten
      // name still lands on the right side.
      const builtinNames = onDemand ? names.filter((n) => onDemand.hasRegistered(n)) : []
      const externNames = names.filter((n) => !builtinNames.includes(n))

      if (builtinNames.length > 0 && onDemand) {
        const own = onDemand.onDemandDefinitions(builtinNames)
        loaded.push(
          ...own.loaded.map((d) => ({
            name: d.name,
            description: d.description,
            ...(d.usage ? { usage: d.usage } : {}),
            inputSchema: d.inputSchema,
            serverName: 'builtin',
          })),
        )
        skipped.push(...own.skipped)
        // The run's surface is the same conversation-scoped object in practice;
        // admitting through the context keeps a hand-built call honest too.
        ctx.toolSurface?.advertise(own.loaded.map((d) => d.name))
      }

      if (externNames.length > 0) {
        const result = await hub.load(externNames)
        loaded.push(
          ...result.loaded.map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
            serverName: t.serverName,
          })),
        )
        skipped.push(...result.skipped)
      }

      return {
        ...text(
          JSON.stringify(
            {
              loaded,
              skipped,
              advertisedNow: loaded.map((t) => t.name),
              hint: '已加载的工具现在可直接 function-call。',
            },
            null,
            2,
          ),
        ),
        // Only an outright failure is an error; a partial load is a success with
        // a note, so the model keeps the tools that did arrive.
        ...(loaded.length === 0 && skipped.length > 0 ? { isError: true } : {}),
      }
    } catch (err) {
      return {
        ...text(`tool::load failed: ${err instanceof Error ? err.message : String(err)}`),
        isError: true,
      }
    }
  }
}

/** Register both, against the hub's face and (desktop only) the on-demand set. */
export function registerToolSearchLoadTools(
  register: (def: ToolDefinition, handler: ToolHandler) => void,
  hub: PluginHub,
  onDemand?: OnDemandCatalog,
): void {
  register(searchDefinition(onDemand !== undefined), createToolSearchHandler(hub, onDemand))
  register(loadDefinition(onDemand !== undefined), createToolLoadHandler(hub, onDemand))
}
