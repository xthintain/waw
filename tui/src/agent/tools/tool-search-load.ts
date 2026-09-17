/**
 * `tool::search` and `tool::load` — the two BUILT-IN tools that reach external ones.
 *
 * Built-in on purpose: if reaching an external tool required an external tool,
 * nothing could ever be reached — and a plugin that failed to start would take
 * the whole discovery path with it. They are also the ONLY built-in code that
 * knows the plugin ecosystem exists, which is what keeps the two catalogues from
 * growing into each other.
 *
 * The search/load split is a context budget, not ceremony. `search` is cheap and
 * returns one-line briefs; `load` is deliberate and returns full schemas. A
 * design without the split either floods the context on every lookup or leaves
 * external tools undiscoverable.
 */
import type { CallToolResult, ToolDefinition, ToolHandler } from '../types.js'
import type { PluginHub } from '../../plugin-hub/hub.js'

export const TOOL_SEARCH_NAME = 'tool::search'
export const TOOL_LOAD_NAME = 'tool::load'

const SEARCH_DEF: ToolDefinition = {
  name: TOOL_SEARCH_NAME,
  description:
    '搜索可用的外部工具（插件 / MCP 提供），返回名称与一句话说明。不含内置工具——内置工具始终直接可用。找到后需 tool::load 加载详情才能真正调用。',
  inputSchema: {
    type: 'object',
    properties: {
      q: { type: 'string', description: '关键词（工具名或描述）' },
      limit: { type: 'number', description: '返回条数，默认 20，最大 50' },
    },
    required: ['q'],
  },
  usage: '搜索外部工具摘要；要调用请先 tool::load。',
  source: 'builtin',
}

const LOAD_DEF: ToolDefinition = {
  name: TOOL_LOAD_NAME,
  description:
    '把外部工具的完整定义加载进本轮上下文，加载后可直接 function-call。不含内置工具（内置始终可用）。传 name 或 names。',
  inputSchema: {
    type: 'object',
    properties: {
      names: { type: 'array', items: { type: 'string' }, description: '要加载的工具名列表' },
      name: { type: 'string', description: '单个工具名（与 names 合并）' },
    },
  },
  usage: '加载外部工具详情并使其可调用。',
  source: 'builtin',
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

export function createToolSearchHandler(hub: PluginHub): ToolHandler {
  return async (args): Promise<CallToolResult> => {
    const q = String(args.q ?? '').trim()
    if (!q) return { ...text('q is required'), isError: true }
    const limit = args.limit !== undefined ? Number(args.limit) : undefined
    try {
      const hits = hub.search(q, limit)
      return text(
        JSON.stringify(
          {
            query: q,
            count: hits.length,
            hits,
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

export function createToolLoadHandler(hub: PluginHub): ToolHandler {
  return async (args): Promise<CallToolResult> => {
    const names = collectNames(args)
    if (names.length === 0) {
      return { ...text('name or names is required'), isError: true }
    }
    try {
      const { loaded, skipped } = await hub.load(names)
      return {
        ...text(
          JSON.stringify(
            {
              loaded: loaded.map((t) => ({
                name: t.name,
                description: t.description,
                inputSchema: t.inputSchema,
                serverName: t.serverName,
              })),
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

/** Register both, against the hub's face. */
export function registerToolSearchLoadTools(
  register: (def: ToolDefinition, handler: ToolHandler) => void,
  hub: PluginHub,
): void {
  register(SEARCH_DEF, createToolSearchHandler(hub))
  register(LOAD_DEF, createToolLoadHandler(hub))
}
