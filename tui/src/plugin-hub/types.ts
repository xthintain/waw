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
  /**
   * No wire at all: the tools are JavaScript functions living in the plugin that
   * declared them.
   *
   * This exists because the alternative made "write a plugin" mean "write an MCP
   * server AND a plugin file" — two programs, a process boundary and a JSON
   * protocol, to add one function the host could have called directly. The rest
   * of the ecosystem does not care which it is: a local server is catalogued,
   * searched, loaded, gated and listed exactly like a remote one. Only the way it
   * is reached differs, and that is settled here.
   */
  | 'local'
  /**
   * A skill book on disk: a directory holding SKILL.md. It offers NO tools — the
   * model reads it (`skill::read`) and follows it, and its presence is what the
   * prompt index advertises. Modelled as a transport so install, listing,
   * enable/disable and uninstall all reuse the ordinary server lifecycle.
   */
  | 'file'

/** How a plugin was brought in. */
export type PluginOrigin =
  /** A local directory holding a plugin manifest. */
  | 'local'
  /** Imported from another tool's config (claude mcpServers, codex TOML). */
  | 'import'
  /** Declared straight in the TUI config. */
  | 'config'
  /** Installed from a market (GitHub / ClawHub) as a skill book. */
  | 'skill'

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
  /**
   * The UI plugin that declared this server, when one did.
   *
   * Recorded because unloading a plugin must take back EVERYTHING it brought —
   * its surface, its stages, and the servers it declared. Without this the
   * servers would outlive their author, and a plugin reloaded from an edited file
   * would find the previous run's servers still standing. Absent for a server the
   * user declared directly: nobody else should be able to remove that.
   */
  declaredBy?: string
  /**
   * Present for `transport: 'file'`: where the book came from. The directory is
   * derived (`<skillsDir>/<id>`) rather than stored, so moving the config dir or
   * a skill root never leaves a stale absolute path behind.
   */
  skill?: SkillBookMeta
}

/**
 * Where a skill book came from.
 *
 * Deliberately NOT `SkillSource`: that union is the install channels
 * (`installSkill` branches on it and treats `clawhub` as non-null), and a
 * program-provided book never travels through them. Widening it there would put
 * a `builtin` request on a code path that asserts a ClawHub ref exists.
 */
export type SkillBookSource = 'github' | 'clawhub' | 'builtin'

/** Provenance of an installed skill book. */
export interface SkillBookMeta {
  source: SkillBookSource
  /** Canonical ref: `owner/repo[/subdir][@ref]` or `owner/slug`. */
  ref: string
  version?: string
  description?: string
  /** Book-root-relative paths, SKILL.md first. */
  files?: string[]
  installedAt?: string
  githubRepo?: string
  githubRef?: string
  subdir?: string
  clawhubRef?: string
  clawhubVersion?: string
  clawhubUrl?: string
}

/**
 * One tool offered by a plugin server.
 *
 * Declared before the connection types because they refer to it.
 */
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

/**
 * A tool call's result, as this module produces it.
 *
 * Lives here rather than beside `McpConnection` because it is the ecosystem's
 * contract, not MCP's: a local tool returns the same shape from a plain function,
 * and the hub — which does not know which kind it is holding — has to name it.
 */
export interface ExternCallResult {
  content: Array<{ type: 'text'; text: string }>
  isError?: boolean
}

/**
 * What the hub needs from any way of reaching one server's tools.
 *
 * Extracted so `McpConnection` (a child process or a socket) and
 * `LocalConnection` (functions in this process) are the SAME thing to the hub.
 * That is what lets a local tool be catalogued, searched, loaded, gated, called
 * and torn down through the identical code path — the hub never asks how a tool
 * is reached, only that it is.
 */
export interface PluginConnection {
  /** Bring the connection up. Idempotent from the hub's side; called once per life. */
  connect(): Promise<void>
  /** The tools this server offers, as the ecosystem's own type. */
  listTools(): Promise<ExternTool[]>
  /** Run one tool, normalising the result to text blocks. */
  call(name: string, args: Record<string, unknown>): Promise<ExternCallResult>
  /** Release it. Safe to call on a connection that never came up. */
  close(): Promise<void>
  readonly id: string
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
  /** The plugin that declared it, when one did — see `PluginServer.declaredBy`. */
  declaredBy?: string
  /** Provenance of a skill book (`transport: 'file'`). */
  skill?: SkillBookMeta
}
