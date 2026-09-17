/**
 * The plugin hub — the ecosystem's public face, and its only door.
 *
 * Everything the built-in layer needs passes through here: `search` reads the
 * catalogue, `load` brings tools into the run, `call` runs one. Transports,
 * connections, the store and process reaping stay behind this boundary, so the
 * built-in registry never learns what MCP is and this module never learns what a
 * built-in tool is.
 *
 * Lifecycle is LAZY. A declared server starts only when something asks for its
 * tools — booting a CLI must not spawn a dozen child processes for servers the
 * session may never touch. Failures are per-server: one broken plugin costs only
 * itself, and a later `load` retries it.
 */
import type { McpConnection, ExternCallResult } from './mcp-client.js'
import { ExternRegistry } from './registry.js'
import type { ExternTool, PluginServer, ServerStatus, ToolBrief } from './types.js'

export interface LoadResult {
  /** Full definitions — schema included — for the tools now admitted to the run. */
  loaded: ExternTool[]
  /** Tools that could not be admitted, each with a reason worth showing. */
  skipped: Array<{ name: string; reason: string }>
}

export interface PluginHubDeps {
  /** Declared servers, from the store. */
  servers: PluginServer[]
  /**
   * Build a connection for one server. Injected so tests drive the hub with
   * stubs; production passes the transport factory + MCP client.
   */
  connect: (server: PluginServer) => McpConnection
  /** Called whenever a server's state changes, for the UI to mirror. */
  onStatus?: (status: ServerStatus) => void
  /**
   * Called after the DECLARATIONS change (add / remove / enable), with the full
   * list. The hub does not know what a file is — the store persists, and this is
   * the only place the hub hands it what to write.
   *
   * Deliberately not called for a mere state change (`active` → `done`): live
   * state is not a declaration, and writing it would have the file claim a
   * server is running when it is not.
   */
  onChange?: (servers: PluginServer[]) => void
}

export class PluginHub {
  private readonly registry = new ExternRegistry()
  private readonly conns = new Map<string, McpConnection>()
  private readonly states = new Map<string, ServerStatus>()
  /** Tools admitted to the run — the gate `call` enforces. */
  private readonly loaded = new Set<string>()
  /**
   * The live declarations. A COPY of what was passed in, not the caller's array:
   * the catalogue is modifiable at runtime (`addServer` / `removeServer`), and
   * mutating the array the caller still holds would make ownership of it
   * ambiguous — the store, not the hub, is what persists.
   */
  private readonly servers: PluginServer[]
  private readonly deps: PluginHubDeps
  private disposed = false
  /** In-flight boot starts, so `startAutoLoad` can be awaited to their end. */
  private readonly autoStarts = new Map<string, Promise<{ ok: boolean; reason?: string }>>()

  constructor(deps: PluginHubDeps) {
    this.servers = [...deps.servers]
    this.deps = deps
    for (const s of this.servers) this.states.set(s.id, statusOf(s))
  }

  status(): ServerStatus[] {
    return [...this.states.values()]
  }

  /** The declarations as they stand now — what a store should be told. */
  listServers(): PluginServer[] {
    return [...this.servers]
  }

  /**
   * Add or replace a server. Adding is NOT loading: the process stays down until
   * something asks for its tools, exactly as at boot.
   *
   * Replacing an existing id keeps it from becoming a duplicate entry, and a
   * replaced server that is currently live is torn down first — otherwise the
   * running process would keep serving the old declaration.
   */
  addServer(server: PluginServer): void {
    const i = this.servers.findIndex((s) => s.id === server.id)
    if (i >= 0) {
      this.servers[i] = server
      this.teardown(server.id)
      // Preserve the enabled flag: re-declaring a parked plugin must not
      // silently switch it back on.
      const wasEnabled = this.states.get(server.id)?.enabled ?? true
      this.servers[i] = { ...server, enabled: wasEnabled }
      this.states.set(server.id, { ...statusOf(server), enabled: wasEnabled })
    } else {
      this.servers.push(server)
      this.states.set(server.id, statusOf(server))
    }
    this.deps.onStatus?.(this.states.get(server.id)!)
    this.persist()
    // Declared for boot? Then boot is NOW — the CLI is already running.
    this.kickAutoLoad(this.servers.find((s) => s.id === server.id)!)
  }

  /**
   * Remove a server completely: declaration, process, and catalogue.
   *
   * All three matter, and dropping only the declaration is the dangerous case —
   * its tools would still answer `search` while being impossible to call, so the
   * model would be offered a tool that can never run.
   *
   * A server declared in the user's config file is REFUSED: that file is theirs,
   * and a removal here would only return on the next boot, which is a worse
   * surprise than being told no.
   */
  removeServer(id: string): { ok: boolean; reason?: string } {
    const status = this.states.get(id)
    if (!status) return { ok: false, reason: `unknown plugin: ${id}` }
    if (status.origin === 'config') {
      return { ok: false, reason: `"${id}" is declared in your config file — disable it instead` }
    }
    this.teardown(id)
    this.states.delete(id)
    const i = this.servers.findIndex((s) => s.id === id)
    if (i >= 0) this.servers.splice(i, 1)
    this.persist()
    return { ok: true }
  }

  /**
   * Switch a server on or off. Disabling keeps the declaration and everything it
   * was configured with, but stops the process and withdraws its tools.
   *
   * A config-declared server CAN be disabled — that is a session-level decision
   * that writes no file, which is exactly why it is offered where removal is not.
   */
  setEnabled(id: string, on: boolean): void {
    const status = this.states.get(id)
    if (!status) return
    const i = this.servers.findIndex((s) => s.id === id)
    // A config-declared server's toggle is NOT written anywhere: config.json is
    // the user's own file, and recording a session decision into the program's
    // store would let the two disagree about the same server on the next boot.
    const writeThrough = status.origin !== 'config'
    if (!on) {
      this.teardown(id)
      this.setState(id, { enabled: false, state: 'idle', toolCount: 0, pids: [] })
    } else {
      // Re-enabling only lifts the flag: the server is still idle, and starts on
      // the next `load` like any other — switching it on is not asking it to run.
      this.setState(id, { enabled: true })
    }
    if (i >= 0 && writeThrough) {
      this.servers[i] = on
        ? stripEnabled(this.servers[i]!)
        : { ...this.servers[i]!, enabled: false }
      this.persist()
    }
  }

  /**
   * Start the servers declared for boot. The hub is lazy by default, so this is
   * the one path that spawns processes nobody has asked for yet — and only for the
   * servers that opted in (`autoLoad`).
   *
   * Awaiting it is how a caller learns the outcome; a plugin calling
   * `addServer` waits on it so it can tell the user its server is up (or why it
   * is not). Failures are per-server and already reported through `onStatus`,
   * which the registry draws.
   */
  async startAutoLoad(): Promise<void> {
    for (const s of this.servers) this.kickAutoLoad(s)
    await Promise.all([...this.autoStarts.values()])
  }

  /**
   * Begin the boot start of one server, ONCE.
   *
   * Called both at boot and from `addServer`: a plugin declares its server while
   * plugins load, which is AFTER boot, so a boot-only kick would leave every
   * plugin-declared `autoLoad` server parked forever.
   */
  private kickAutoLoad(server: PluginServer): void {
    if (!server.autoLoad || this.disposed) return
    if (!this.states.get(server.id)?.enabled) return
    if (this.autoStarts.has(server.id)) return
    const started = this.ensureLive(server).finally(() => this.autoStarts.delete(server.id))
    this.autoStarts.set(server.id, started)
  }

  /** Hand the current declarations to whoever persists them. */
  private persist(): void {
    this.deps.onChange?.(this.listServers())
  }

  /**
   * Tear down and restart one server, re-reading its tools.
   *
   * This is the repair action for a failed plugin AND the refresh action for a
   * live one whose tool list has changed: the old tools are dropped BEFORE the
   * reconnect, so a tool the server no longer offers actually disappears instead
   * of lingering in the catalogue.
   */
  async reload(id: string): Promise<{ ok: true } | { ok: false; reason: string }> {
    const server = this.servers.find((s) => s.id === id)
    if (!server) throw new Error(`unknown plugin: ${id}`)
    if (!this.states.get(id)?.enabled) {
      return { ok: false, reason: `"${id}" is disabled` }
    }
    this.teardown(id)
    const started = await this.ensureLive(server)
    return started
  }

  /** Drop a server's process, its catalogue slice, and its admitted names. */
  private teardown(id: string): void {
    const conn = this.conns.get(id)
    if (conn) {
      this.conns.delete(id)
      // Fire and forget: the caller is synchronous (a keypress), and the SDK's
      // close ends stdin then signals with its own timeout. Leaving it un-awaited
      // keeps the UI responsive; the process still dies on its own.
      void Promise.resolve(conn.close()).catch(() => {
        // A server that already died leaves nothing to close.
      })
    }
    // Withdraw the tool names this server contributed, from BOTH the catalogue
    // and the run's admitted set — a name left in `loaded` would keep the gate
    // open for a tool that no longer exists.
    for (const name of this.registry.unregisterServer(id)) this.loaded.delete(name)
  }

  /** Brief hits from what is ALREADY catalogued. Never starts a server. */
  search(q: string, limit?: number): ToolBrief[] {
    return this.registry.search(q, limit)
  }

  /** Is this tool admitted to the run? */
  isLoaded(name: string): boolean {
    return this.loaded.has(name)
  }

  /**
   * The tools admitted to this run, as full definitions. This is what the run's
   * advertise surface reads, so a loaded tool actually reaches the model's
   * `tools[]` — without it, `load` would admit a name the model could never see.
   */
  listLoaded(): ExternTool[] {
    const out: ExternTool[] = []
    for (const name of this.loaded) {
      const t = this.registry.get(name)
      if (t) out.push(t)
    }
    return out
  }

  /**
   * Admit tools to the run, starting whatever server owns each one.
   *
   * Returns the full definitions for the ones that made it — that schema is the
   * entire reason `load` exists as a separate step from `search`.
   */
  async load(names: string[]): Promise<LoadResult> {
    const wanted = [...new Set(names.map((n) => n.trim()).filter(Boolean))]
    const result: LoadResult = { loaded: [], skipped: [] }

    // Not catalogued yet: this is the normal path on a cold start, where the
    // name came from config or the user rather than from a previous search.
    for (const name of wanted) {
      if (this.registry.get(name)) continue
      const started = await this.ensureOwnerOf(name)
      if (!started.ok) result.skipped.push({ name, reason: started.reason })
    }

    for (const name of wanted) {
      if (result.skipped.some((s) => s.name === name)) continue
      const tool = this.registry.get(name)
      if (!tool) {
        result.skipped.push({ name, reason: `not found: no plugin offers "${name}"` })
        continue
      }
      this.loaded.add(name)
      result.loaded.push(tool)
    }
    return result
  }

  /** Run one loaded tool. Refuses anything not admitted, or not catalogued. */
  async call(name: string, args: Record<string, unknown>): Promise<ExternCallResult> {
    const tool = this.registry.get(name)
    if (!tool) throw new Error(`unknown tool: ${name}`)
    // The gate that gives `load` its meaning: without it the model could call
    // anything whose name it guessed, and search/load would be pure ceremony.
    if (!this.loaded.has(name)) {
      throw new Error(`tool not loaded: ${name} — load it before calling (tool::load)`)
    }
    const conn = this.conns.get(tool.serverId)
    if (!conn) throw new Error(`plugin not running for tool: ${name}`)
    const out = await conn.call(name, args)
    this.registry.recordUse(name)
    return out
  }

  /**
   * Start the server that offers `name`, cataloguing its tools.
   *
   * A declared server's id sometimes prefixes its tool names, but nothing makes
   * it: a server called `weather` is free to offer `get_weather`. So the prefix
   * is only a HINT that lets the likely owner start first — the answer is
   * whichever server actually offers the tool, which means starting servers and
   * looking, in order, stopping at the first that has it.
   *
   * The cost is bounded by the servers declared before the owner, and only paid
   * on a cold load. Once a server is live its tools are catalogued, so later
   * loads of its other tools skip all of this.
   */
  private async ensureOwnerOf(name: string): Promise<{ ok: true } | { ok: false; reason: string }> {
    // A disabled server is never a candidate: it must not start, no matter who
    // asks or what they ask for.
    const live = this.servers.filter((s) => this.states.get(s.id)?.enabled !== false)
    const disabled = this.servers.filter((s) => this.states.get(s.id)?.enabled === false)
    // The server whose id prefixes this tool name is the likely owner, so it
    // goes first — but it is only a hint; the answer is whoever has the tool.
    const hinted = live.find((s) => name.startsWith(`${s.id}_`) || name.startsWith(`${s.id}:`))
    const order = hinted ? [hinted, ...live.filter((s) => s !== hinted)] : live

    let firstFailure: string | undefined
    for (const server of order) {
      const started = await this.ensureLive(server)
      if (started.ok) {
        // Already live from an earlier load: `ensureLive` is idempotent and the
        // catalogue is current, so this answer is final.
        if (this.registry.get(name)) return { ok: true }
        continue
      }
      // Remember why the first one failed, but keep looking: a server that
      // cannot start is not evidence that no server offers this tool.
      firstFailure ??= started.reason
    }
    if (firstFailure) return { ok: false, reason: firstFailure }
    // Nothing enabled offers it. Name the switch when one could be responsible:
    // "you turned it off" has an obvious fix, "nobody has it" does not.
    if (disabled.length > 0) {
      return {
        ok: false,
        reason: `not found: no enabled plugin offers "${name}" (${disabled.map((s) => s.id).join(', ')} disabled)`,
      }
    }
    return { ok: false, reason: `not found: no plugin offers "${name}"` }
  }

  /** Bring one server up (idempotent), cataloguing its tools. */
  private async ensureLive(
    server: PluginServer,
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    if (this.conns.has(server.id)) return { ok: true }
    let conn: McpConnection
    try {
      conn = this.deps.connect(server)
      await conn.connect()
      const tools = await conn.listTools()
      // Register only after a clean connect + enumerate, so a half-started
      // server never leaves tools in the catalogue that cannot be called.
      for (const t of tools) {
        if (!this.registry.get(t.name)) this.registry.register(t)
      }
      this.conns.set(server.id, conn)
      this.setState(server.id, {
        state: 'active',
        toolCount: tools.length,
        pids: [],
        error: undefined,
      })
      return { ok: true }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      this.setState(server.id, { state: 'error', error: reason, toolCount: 0, pids: [] })
      return { ok: false, reason }
    }
  }

  private setState(id: string, patch: Partial<ServerStatus>): void {
    const prev = this.states.get(id)
    if (!prev) return
    const next = { ...prev, ...patch }
    this.states.set(id, next)
    this.deps.onStatus?.(next)
  }

  /** Close every live connection. Safe to call twice, or with nothing loaded. */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    const conns = [...this.conns.values()]
    this.conns.clear()
    for (const c of conns) {
      try {
        await c.close()
      } catch {
        // A server that already died leaves nothing to close.
      }
    }
    for (const [id, st] of this.states) {
      if (st.state === 'active') this.setState(id, { state: 'done', toolCount: st.toolCount })
    }
  }
}

/**
 * A server's starting status. Everything the manager UI needs is derived from
 * the declaration plus the two facts that are true before anything starts: it is
 * enabled, and it is idle.
 */
function statusOf(s: PluginServer): ServerStatus {
  return {
    id: s.id,
    name: s.name,
    state: 'idle',
    transport: s.transport,
    toolCount: 0,
    pids: [],
    // `enabled` is absent on files written before the field existed, and absent
    // has to keep meaning switched-on.
    enabled: s.enabled !== false,
    origin: s.origin,
  }
}

/** Drop the `enabled: false` marker, so the stored form stays minimal. */
function stripEnabled(s: PluginServer): PluginServer {
  const { enabled: _enabled, ...rest } = s
  return rest
}
