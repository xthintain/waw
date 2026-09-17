/**
 * The plugin ecosystem's own contracts.
 *
 * Deliberately self-contained: this module does NOT import from `agent/`. The
 * plugin ecosystem is a standalone unit whose job is "own the external tools";
 * the built-in layer reaches IN to it (through the two built-in tools
 * `tool::search` / `tool::load`), and never the other way. One-way dependency is
 * what keeps the two catalogues from growing into each other.
 */

/** Which wire the external server speaks. */
export type PluginTransport =
  /** A child process over stdin/stdout — the common local case. */
  | 'stdio'
  /** An HTTP endpoint using MCP's Streamable HTTP. */
  | 'http'
  /** The older HTTP+SSE transport. */
  | 'sse'

/** How a plugin was brought in. */
export type PluginOrigin =
  /** A local directory holding a plugin manifest. */
  | 'local'
  /** Imported from another tool's config (claude mcpServers, codex TOML). */
  | 'import'
  /** Declared straight in the TUI config. */
  | 'config'

/** Where a plugin is in its life. Reported by the plugin, never inferred. */
export type PluginState =
  /** Known and catalogued, process not started. */
  | 'idle'
  /** Process up, tools callable. */
  | 'active'
  /** Process exited cleanly. */
  | 'done'
  /** Failed to start or crashed. */
  | 'error'

/** One external server the ecosystem knows about. */
export interface PluginServer {
  /** Stable id — how config, the store and the registry refer to it. */
  id: string
  /** Display name, also the `serverName` stamped on the tools it offers. */
  name: string
  transport: PluginTransport
  /** stdio: the program. http/sse: the URL. */
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  origin: PluginOrigin
  /** Start this plugin during boot instead of waiting for a `tool::load`. */
  autoLoad?: boolean
  /**
   * Switched off? A disabled server keeps this declaration (and everything it
   * was configured with) but is never started — the way to park a plugin without
   * forgetting how it was set up. Absent means enabled, so an older
   * `plugins.json` written before this field existed still reads as switched on.
   */
  enabled?: boolean
}

/** One tool offered by a plugin server. */
export interface ExternTool {
  name: string
  description?: string
  /** Full JSON Schema — carried, but never shown by `search`. */
  inputSchema: {
    type: 'object'
    properties?: Record<string, unknown>
    required?: string[]
  }
  serverId: string
  serverName: string
}

/** What `search` returns: enough to choose, not enough to call. */
export interface ToolBrief {
  name: string
  brief: string
  serverId: string
  serverName: string
}

/** Live state of one server, as the hub holds it. */
export interface ServerStatus {
  id: string
  name: string
  state: PluginState
  /** How it connects — the registry shows this so a wrong transport is visible. */
  transport: PluginTransport
  /** How many tools it contributed — 0 until it has connected. */
  toolCount: number
  /** Child PIDs it owns (stdio only), for the host to display. */
  pids: number[]
  /** Why it failed, when `state === 'error'`. */
  error?: string
  /**
   * Switched on? A disabled server keeps its declaration (and its settings) but
   * is never started and contributes no tools — the way to park a misbehaving
   * plugin without losing how it was configured.
   */
  enabled: boolean
  /**
   * How it got here. The registry reads this to decide what it may offer: a
   * server declared in the user's own config file can be switched off but not
   * deleted, because deleting it would only come back on the next boot.
   */
  origin: PluginOrigin
}
