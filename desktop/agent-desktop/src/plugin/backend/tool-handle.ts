/**
 * What a plugin may do with the program's tool catalogue.
 *
 * Declared HERE, in the plugin layer's own terms, rather than importing the hub's
 * types — the same rule every other seam in this codebase follows
 * (`ExternToolGate`, `ModuleHandle`, `ServerRow`). The plugin layer gets no
 * dependency on `plugin-hub/`, so a change to how a tool is reached is not a
 * change to what a plugin compiles against.
 *
 * WHY THIS IS THE IMPORTANT HALF OF THE PLUGIN API
 *
 * Before it, a plugin could offer a tool only by shipping an MCP server and
 * spawning it. That is a real capability and it stays — but as the ONLY way in,
 * it made the extension surface nominally open and practically closed: adding one
 * function meant writing a second program, a process boundary and a JSON-RPC
 * handshake to carry it. Almost nobody does that; almost everybody would write
 * the function.
 *
 * So this is the door. A plugin registers a spec and a function, and the tool it
 * gets is an ordinary tool: found by `tool::search`, admitted by `tool::load`,
 * gated until then, listed in `/tools`, and switched off with its server in
 * `/plugins`.
 *
 * IT CANNOT WITHDRAW ANYTHING IT DID NOT ADD, and it cannot see the built-ins at
 * all. The catalogue is read-only about everything else, like the rest of the API.
 */

/** A tool's result, as a plugin writes it. */
export interface ToolResult {
  content: Array<{ type: 'text'; text: string }>
  isError?: boolean
}

/**
 * A tool's implementation.
 *
 * Returning a plain STRING is allowed and means one text block — the answer a
 * plugin wants nine times in ten, and making it write the wrapper would be
 * ceremony for the common case. Throwing is also allowed: the failure reaches the
 * model as a tool error it can read, exactly as an MCP server's would.
 */
export type ToolHandler = (
  args: Record<string, unknown>,
) => string | ToolResult | Promise<string | ToolResult>

/** What a plugin declares about one tool — everything but the function. */
export interface ToolSpec {
  /** The name the model calls. Must be unique across the whole catalogue. */
  name: string
  description?: string
  /** The JSON Schema shown at `tool::load`. Omitted means the tool takes no arguments. */
  inputSchema?: {
    type: 'object'
    properties?: Record<string, unknown>
    required?: string[]
  }
}

/**
 * A plugin's handle on its own tools.
 *
 * Returns refusals rather than throwing, like `ModuleHandle.insertStage` and for
 * the same reason: a plugin that cannot take its place should be able to say so
 * in its panel instead of failing to load. A name clash with another plugin's
 * tool is the ordinary case, and it is a message, not a crash.
 */
export interface ToolHandle {
  /** Declare an in-process tool. Registers the handler; the server appears if new. */
  register(spec: ToolSpec, handler: ToolHandler): { ok: boolean; reason?: string }
  /** Withdraw a tool this plugin registered. Idempotent. */
  unregister(name: string): { ok: boolean; reason?: string }
  /** The names this plugin currently offers, in registration order. */
  names(): string[]
}

/**
 * The slice of the ecosystem this handle drives.
 *
 * The host satisfies it with the plugin hub — structurally, so neither side names
 * the other. `declaredBy` is here for the same reason it exists on a server: the
 * hub has to know whose declaration it may take back when a plugin unloads.
 */
export interface LocalToolSink {
  registerLocalTool(
    serverId: string,
    serverName: string,
    spec: ToolSpec,
    handler: (args: Record<string, unknown>) => ToolResult | Promise<ToolResult>,
    declaredBy?: string,
  ): { ok: boolean; reason?: string }
  unregisterLocalTool(serverId: string, name: string): { ok: boolean; reason?: string }
}

export interface ToolHandleDeps {
  /** The plugin this handle belongs to — stamped on everything it registers. */
  plugin: string
  /** The server its tools appear under. One per plugin. */
  serverId: string
  sink: LocalToolSink
}

/**
 * Build one plugin's tool handle.
 *
 * `serverName` is the plugin's own name, so `/plugins` and `/tools` read as the
 * plugin rather than as an id nobody chose.
 */
export function createToolHandle(deps: ToolHandleDeps): ToolHandle {
  const mine: string[] = []

  return {
    register(spec, handler) {
      if (typeof handler !== 'function') {
        return { ok: false, reason: `tool "${spec.name}" was registered without a handler` }
      }
      const res = deps.sink.registerLocalTool(
        deps.serverId,
        deps.plugin,
        spec,
        // A string is the one-text-block case. Wrapped HERE, at the boundary the
        // plugin writes against, so the catalogue below only ever sees the real
        // shape and no downstream code has to ask which it got.
        async (args) => {
          const out = await handler(args)
          return typeof out === 'string' ? { content: [{ type: 'text', text: out }] } : out
        },
        deps.plugin,
      )
      if (!res.ok) return res
      if (!mine.includes(spec.name)) mine.push(spec.name)
      return { ok: true }
    },

    unregister(name) {
      const res = deps.sink.unregisterLocalTool(deps.serverId, name)
      if (!res.ok) return res
      const i = mine.indexOf(name)
      if (i >= 0) mine.splice(i, 1)
      return { ok: true }
    },

    names: () => [...mine],
  }
}

/**
 * The handle a plugin gets when the host has no plugin ecosystem.
 *
 * Refuses everything and says why, mirroring `EMPTY_MODULE_HANDLE`. An empty
 * object that looked like it worked would be the silent no-op both handles exist
 * to avoid.
 */
export const EMPTY_TOOL_HANDLE: ToolHandle = {
  register: (spec) => ({
    ok: false,
    reason: `tool ${spec.name} registers on tui-host (api.capabilities.tools), not in the browser`,
  }),
  unregister: (name) => ({ ok: false, reason: `${name} was never registered here` }),
  names: () => [],
}
