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
import { FileConnection } from './file-connection.js'
import { LocalConnection } from './local-connection.js'
import { LocalToolTable } from './local-tools.js'
import type { LocalToolHandler, LocalToolSpec } from './local-tools.js'
import { ExternRegistry } from './registry.js'
import type {
  ExternCallResult,
  ExternTool,
  PluginConnection,
  PluginServer,
  ServerStatus,
  ToolBrief,
} from './types.js'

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
   * Build a connection for one server OVER A WIRE. Injected so tests drive the
   * hub with stubs; production passes the transport factory + MCP client.
   *
   * Never called for `transport: 'local'` — those tools are already in this
   * process, so the hub builds their connection itself rather than asking how to
   * reach something that is not being reached.
   */
  connect: (server: PluginServer) => PluginConnection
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
  /**
   * Ids the user switched off in an earlier session.
   *
   * Handed in because the hub has to apply the decision the moment a declaration
   * ARRIVES, not only to the ones it was constructed with: a plugin declares its
   * server during load, after boot, and that is precisely the declaration whose
   * switch would otherwise be forgotten. See `PluginStore` for why the decision
   * is kept apart from the declaration in the first place.
   */
  disabled?: string[]
}

export class PluginHub {
  private readonly registry = new ExternRegistry()
  private readonly conns = new Map<string, PluginConnection>()
  /**
   * The in-process tools, held here rather than injected.
   *
   * The hub is the one object that must know about both kinds — it decides which
   * connection a server gets — so the table it is paired with is its own. Handing
   * it in would be a second place that knows a local server exists.
   */
  private readonly localTools = new LocalToolTable()
  private readonly states = new Map<string, ServerStatus>()
  /**
   * Tools admitted to the SESSION — the gate `call` enforces.
   *
   * Session, not run, and the distinction is the contract this set used to leave
   * unsaid (an audit flagged it as an open question before the runtime
   * registration door was opened, rightly: it decides whether a plugin's tool
   * leaks across runs). Per-session is the deliberate answer:
   *
   *   · `tool::load` is the model's admission step, and re-admitting on every
   *     user message would spend the context budget the search/load split exists
   *     to protect — the model would re-search and re-load after every turn;
   *   · a tool a plugin registered is not a LEAK: registering tools is what a
   *     plugin is for, and it is visible in `/plugins` as a server row the user
   *     can switch off or remove at any time.
   *
   * What is NOT allowed is a name left in here for a tool that no longer exists —
   * hence every removal path (`unregisterLocalTool`, `unregisterServer`,
   * `teardown`) deletes from this set as well as the catalogue.
   */
  private readonly loaded = new Set<string>()
  /**
   * The live declarations. A COPY of what was passed in, not the caller's array:
   * the catalogue is modifiable at runtime (`addServer` / `removeServer`), and
   * mutating the array the caller still holds would make ownership of it
   * ambiguous — the store, not the hub, is what persists.
   */
  private readonly servers: PluginServer[]
  private readonly deps: PluginHubDeps
  /**
   * The user's off-decisions, by server id.
   *
   * Held here rather than read from the declaration, because the declaration is
   * the plugin's and comes and goes: a plugin's server is re-declared on every
   * load, so a switch stored only on it would be erased by the unload that
   * precedes every re-declaration. `persist()` is what gets it written; it rides
   * out on the declarations' `enabled` flag, which `PluginStore.upsert` routes
   * back to its own home.
   *
   * Removal (`removeServer` / `removeServersOf`) does NOT touch this set: taking
   * a declaration away says nothing about what the user decided.
   */
  private readonly off = new Set<string>()
  private disposed = false
  /** In-flight boot starts, so `startAutoLoad` can be awaited to their end. */
  private readonly autoStarts = new Map<string, Promise<{ ok: boolean; reason?: string }>>()

  constructor(deps: PluginHubDeps) {
    this.servers = [...deps.servers]
    this.deps = deps
    for (const id of deps.disabled ?? []) this.off.add(id)
    for (const s of this.servers) this.states.set(s.id, statusOf(s, this.off.has(s.id)))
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
    // An id the user switched off stays off. Asked of the off-set rather than of
    // the previous state, because on the boot after an unload there IS no
    // previous state: the declaration was taken back and this is the plugin
    // declaring it afresh — the exact moment the answer must come from memory.
    const wasEnabled = this.states.get(server.id)?.enabled ?? !this.off.has(server.id)
    if (i >= 0) {
      this.servers[i] = server
      this.teardown(server.id)
      this.servers[i] = { ...server, enabled: wasEnabled }
      this.states.set(server.id, { ...statusOf(server), enabled: wasEnabled })
    } else {
      this.servers.push(server)
      this.states.set(server.id, statusOf(server, !wasEnabled))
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
    // The same rule as a config declaration, for the same reason: a builtin book
    // is re-asserted on the next boot, so "removed" would only mean "back
    // tomorrow" — with the directory deleted in the meantime.
    if (status.skill?.source === 'builtin') {
      return { ok: false, reason: `"${id}" is a built-in skill — disable it instead` }
    }
    this.teardown(id)
    // The functions go too. `teardown` deliberately keeps them — a reload or a
    // re-enable must find them again — but a REMOVED server is never coming back
    // through this hub, so keeping them would only be a leak of closures.
    this.localTools.drop(id)
    this.states.delete(id)
    const i = this.servers.findIndex((s) => s.id === id)
    if (i >= 0) this.servers.splice(i, 1)
    this.persist()
    return { ok: true }
  }

  /**
   * Take back every server a plugin declared.
   *
   * Called when the plugin is unloaded, and it is the half of unloading that is
   * easy to forget: the plugin's surface and its stages are visibly gone, so
   * nothing looks wrong while its tool servers keep answering — and a plugin
   * reloaded from an edited file would then find the previous run's servers still
   * standing beside the new ones.
   *
   * A config-declared server is skipped: `removeServer` refuses those, and so
   * does this, rather than working around the refusal it just met.
   */
  removeServersOf(plugin: string): string[] {
    const removed: string[] = []
    for (const s of [...this.servers]) {
      if (s.declaredBy !== plugin) continue
      if (this.removeServer(s.id).ok) removed.push(s.id)
    }
    return removed
  }

  /**
   * Take back every server whose declaring plugin is no longer installed.
   *
   * `removeServersOf` covers the ordinary case — a plugin is unloaded, its
   * servers go with it. The hole it cannot cover is a plugin that is simply
   * GONE: its declarations persist in the store with `declaredBy`, nothing
   * unloads a file that is not there, and the rows would then sit in the plugin
   * list forever with no tools behind them and nothing to explain them.
   *
   * The caller supplies the installed set (what the plugin loader found), and
   * every owner outside it is pruned. A DISABLED or FAILED plugin is still in
   * that set — only a missing file counts as uninstalled, so a broken plugin
   * keeps its rows and therefore its explanation.
   */
  pruneOrphanServers(knownPlugins: Iterable<string>): string[] {
    const known = new Set(knownPlugins)
    const owners = new Set<string>()
    for (const server of this.servers) {
      if (server.declaredBy && !known.has(server.declaredBy)) owners.add(server.declaredBy)
    }
    const removed: string[] = []
    for (const owner of owners) removed.push(...this.removeServersOf(owner))
    return removed
  }

  /**
   * Declare one in-process tool. Server created on first call.
   *
   * The server exists from the first registration and is ACTIVE immediately,
   * because there is nothing to start — so `/plugins` shows the plugin's tools
   * the moment the plugin registers them rather than parking a row that will
   * never move. It is otherwise an ordinary server: its tools are catalogued for
   * `search`, admitted by `load`, refused by `call` until then, switched off by
   * `setEnabled`, and withdrawn by `removeServer`.
   *
   * REFUSES rather than throws. A plugin is user-installed code, and a name clash
   * with another plugin's tool is an ordinary mistake it should be able to report
   * in its own panel — not a failed load.
   */
  registerLocalTool(
    serverId: string,
    serverName: string,
    spec: LocalToolSpec,
    handler: LocalToolHandler,
    declaredBy?: string,
  ): { ok: boolean; reason?: string } {
    if (this.disposed) return { ok: false, reason: 'the plugin ecosystem is shut down' }
    const name = spec.name?.trim()
    if (!name) return { ok: false, reason: 'a tool needs a name' }
    if (typeof handler !== 'function') return { ok: false, reason: `"${name}" has no handler` }
    // Checked BEFORE the server is created, so a refused registration does not
    // leave an empty server row behind in `/plugins`.
    const clash = this.registry.get(name)
    if (clash) {
      return { ok: false, reason: `"${name}" is already offered by "${clash.serverName}"` }
    }
    if (!this.states.get(serverId)?.enabled && this.states.has(serverId)) {
      // A parked server stays parked: registering into it would switch it back on
      // through the side door, which is the opposite of what disabling it said.
      return { ok: false, reason: `"${serverId}" is disabled` }
    }

    this.localTools.set(serverId, { ...spec, name }, handler)
    // Parked by the user's DURABLE decision — which, on the boot after an unload,
    // is the only thing left to ask: there is no previous state, because the
    // declaration did not survive. The check above cannot answer this one.
    const parked = !this.states.get(serverId)?.enabled && this.off.has(serverId)
    const server = this.ensureLocalServer(serverId, serverName, declaredBy)
    if (parked) {
      // The row and the handler are kept; only the catalogue place is withheld, so
      // `search` cannot find what `load` would refuse. Withholding the row instead
      // (a refusal) would leave a server the user cannot see and therefore cannot
      // switch back on, and would drop the handler — making the switch one-way.
      this.setState(serverId, {
        enabled: false,
        state: 'idle',
        toolCount: this.localTools.names(serverId).length,
        error: undefined,
      })
      return { ok: true }
    }
    // Live by construction, so the catalogue is updated now rather than at some
    // later load: `search` must find a tool the moment its plugin offered it.
    const tool = this.localTools.toolOf(serverId, server.name, name)
    if (tool && !this.registry.get(name)) this.registry.register(tool)
    this.setState(serverId, {
      state: 'active',
      toolCount: this.localTools.names(serverId).length,
      error: undefined,
    })
    return { ok: true }
  }

  /** Withdraw one in-process tool: table, catalogue, and the admitted set. */
  unregisterLocalTool(serverId: string, name: string): { ok: boolean; reason?: string } {
    if (!this.localTools.delete(serverId, name)) {
      return { ok: false, reason: `"${name}" is not offered by "${serverId}"` }
    }
    this.registry.unregister(name)
    // Both halves, for the same reason `teardown` does it: a name left in
    // `loaded` is a gate standing open for a tool that no longer exists.
    this.loaded.delete(name)
    const st = this.states.get(serverId)
    if (st) this.setState(serverId, { toolCount: this.localTools.names(serverId).length })
    return { ok: true }
  }

  /**
   * The declaration for a local server, creating it if this is the first tool.
   *
   * Marked active and given its connection here, because "starting" a local
   * server is not an event — the tools were already in this process. Everything
   * else (state row, status emission, persistence) is the ordinary path.
   */
  private ensureLocalServer(
    serverId: string,
    serverName: string,
    declaredBy?: string,
  ): PluginServer {
    const existing = this.servers.find((s) => s.id === serverId)
    if (existing) {
      // A connection only appears on the first tool; a reload tears it down
      // while keeping the declaration, so re-establish it if it is missing.
      if (!this.conns.has(serverId)) {
        this.conns.set(serverId, new LocalConnection(existing, this.localTools))
      }
      return existing
    }
    const server: PluginServer = {
      id: serverId,
      name: serverName,
      transport: 'local',
      // 'local' means "a plugin in the program's own directory", which is what
      // `origin` records; the transport already says how it is reached.
      origin: 'local',
      ...(declaredBy ? { declaredBy } : {}),
    }
    this.servers.push(server)
    // Not `active` when the user has it switched off: a parked server's tools are
    // not published (see `registerLocalTool`), so calling it active would draw a
    // running row over a catalogue that does not contain it.
    const parked = this.off.has(serverId)
    this.states.set(serverId, {
      ...statusOf(server, parked),
      state: parked ? 'idle' : 'active',
    })
    // A parked server gets NO connection, and that is what makes the switch work
    // both ways: the connection is what `ensureLive` short-circuits on, so giving
    // one to a parked server would make the later start a no-op and its tools
    // could never be catalogued. Absent, the re-enable + `load` builds it and
    // publishes the table's tools.
    if (!parked) this.conns.set(serverId, new LocalConnection(server, this.localTools))
    this.deps.onStatus?.(this.states.get(serverId)!)
    this.persist()
    return server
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
      const fileBook = this.servers[i]?.transport === 'file'
      // Re-enabling only lifts the flag: the server is still idle, and starts on
      // the next `load` like any other — switching it on is not asking it to run.
      // A book has nothing to start, so it is readable again immediately.
      this.setState(id, fileBook ? { enabled: true, state: 'active' } : { enabled: true })
    }
    if (i >= 0 && writeThrough) {
      // The decision is remembered in BOTH places on purpose, and they are not
      // two sources of truth: the flag on the declaration is what `persist` hands
      // the store, and the store routes it to its own home (see `PluginStore`).
      // `this.off` is what the hub itself answers from — it has to, because the
      // declaration may be gone by the time the question is asked again.
      if (on) this.off.delete(id)
      else this.off.add(id)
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

  /**
   * Hand the current declarations to whoever persists them.
   *
   * Every entry carries the user's off-decision as `enabled: false`. The
   * declarations themselves never store the flag (it lives in `this.off`), and a
   * store that is handed a list without it treats each server as switched ON —
   * so writing the list as-is would quietly re-enable every parked plugin
   * whenever ANY declaration changed (`addServer` does exactly that).
   *
   * `enabled: true` is never written: an absent flag already means "on", and the
   * store routes the flag onto its own decision set rather than into the file.
   */
  private persist(): void {
    const list = this.servers.map((server) => {
      const { enabled: _enabled, ...declaration } = server
      return this.off.has(server.id) ? { ...declaration, enabled: false } : declaration
    })
    this.deps.onChange?.(list)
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
    // asks or what they ask for. A book owns no tool either — including it would
    // mark every skill "started" on the first cold load of an unrelated name.
    const ownable = (s: PluginServer): boolean => s.transport !== 'file'
    const live = this.servers.filter((s) => ownable(s) && this.states.get(s.id)?.enabled !== false)
    const disabled = this.servers.filter(
      (s) => ownable(s) && this.states.get(s.id)?.enabled === false,
    )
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

  /**
   * How to reach one server.
   *
   * The ONLY branch on transport in the hub, and it is the honest one: a local
   * server is not reached, so there is nothing for the injected factory to build.
   * Everything after this is transport-blind.
   */
  private connectionFor(server: PluginServer): PluginConnection {
    if (server.transport === 'file') return new FileConnection(server)
    return server.transport === 'local'
      ? new LocalConnection(server, this.localTools)
      : this.deps.connect(server)
  }

  /** Bring one server up (idempotent), cataloguing its tools. */
  private async ensureLive(
    server: PluginServer,
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    if (this.conns.has(server.id)) return { ok: true }
    let conn: PluginConnection
    try {
      conn = this.connectionFor(server)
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
function statusOf(s: PluginServer, off = false): ServerStatus {
  // `enabled` is absent on files written before the field existed, and absent
  // has to keep meaning switched-on. `off` is the user's durable decision, which
  // is the authority whenever the declaration itself says nothing — see the
  // `off` field on the hub.
  const enabled = s.enabled !== false && !off
  return {
    id: s.id,
    name: s.name,
    // A book has nothing to start: it is readable the moment its row exists.
    state: s.transport === 'file' && enabled ? 'active' : 'idle',
    transport: s.transport,
    toolCount: 0,
    pids: [],
    enabled,
    origin: s.origin,
    ...(s.declaredBy ? { declaredBy: s.declaredBy } : {}),
    ...(s.skill ? { skill: s.skill } : {}),
  }
}

/** Drop the `enabled: false` marker, so the stored form stays minimal. */
function stripEnabled(s: PluginServer): PluginServer {
  const { enabled: _enabled, ...rest } = s
  return rest
}
