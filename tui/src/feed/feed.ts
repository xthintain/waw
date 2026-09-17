import type { AgentEvent } from './events.js'
import { loadConfig } from '../config/index.js'
import type { AppConfig } from '../config/index.js'
import { createComposition } from '../agent/composition.js'
import { ActionQueue } from '../agent/action-queue.js'
import {
  saveSession,
  newSessionId,
  titleFrom,
  listSessions,
  loadSession,
} from '../local/history.js'
import type { SessionMeta } from '../local/history.js'
import type { RunParams, TurnSnapshot } from '../agent/types.js'
import type { Reasoning, StreamBlock, TopMetrics } from '../ui-state/model.js'
import type { SessionConfig } from '../config/session-config.js'
import type { ServerRow } from '../plugin/model.js'
import { buildToolInventory } from '../input/toolIndex.js'
import type { ToolEntry } from '../input/toolIndex.js'
import type { ServerDraft } from '../plugin/server-draft.js'

/**
 * The agent event feed — the frontend consumes `AgentEvent`s from here. The
 * agent's generated token/tool content is the BACKEND SERVICE's job (or, later,
 * the plugin/kernel ecosystem); this interface is the seam where that stream
 * plugs in. The default `kernelFeed()` builds a real kernel via
 * `createComposition(config)` so the app is driven by the agent runner.
 */
export interface Feed {
  /** Subscribe to streamed events. Returns an unsubscribe function. */
  subscribe(cb: (e: AgentEvent) => void): () => void
  /**
   * The config-derived header values, readable SYNCHRONOUSLY so a consumer can
   * seed its first frame (no "boot lie" frame before the stream's metrics land).
   */
  metrics?(): Partial<TopMetrics>
  /** Begin streaming the agent response for a prompt. */
  run(prompt: string): void
  /**
   * Enqueue a user message typed while a run is active. The running kernel
   * drains the queue at its next turn, batching consecutive entries into one
   * merged request, so the interjection is answered within the same run instead
   * of being dropped (web-agent's `type:'queue'` semantics).
   */
  queue(text: string): void
  /**
   * Reply to a pending HITL question.
   */
  respond(id: string, answer: string): void
  /**
   * Switch the reasoning effort for follow-up requests. The kernel reads it per
   * LLM call, so the next turn already uses the new level. Session-scoped: the
   * config file is never touched, so a restart returns to the configured level.
   */
  setReasoning?(effort: Reasoning): void
  /**
   * Register the provider for the restorable configuration (model, reasoning
   * effort, chip order, panes). The App owns that state, the feed owns the
   * session file, so each saved session records the whole configuration instead
   * of just the kernel's half. Called as a closure so it always reads current
   * state; never throws.
   */
  setSessionConfig?(provider: () => SessionConfig): void
  /**
   * The saved sessions, newest first. The feed owns the session files (and the
   * config dir they live under), so listing and loading stay on this side of
   * the seam rather than the App reaching for the filesystem itself.
   */
  sessions?(): Promise<SessionMeta[]>
  /** The transcript of one saved session, or null when the id is unknown. */
  session?(id: string): Promise<{ blocks: StreamBlock[]; title: string } | null>
  /**
   * The plugin ecosystem's servers, as the registry renders them. The feed owns
   * the kernel (and therefore the hub), so the App reads the catalogue through
   * this seam rather than reaching into a module it does not own.
   */
  pluginServers?(): ServerRow[]
  /**
   * The `/tools` inventory: the tools the run advertises, plus the ecosystem's
   * servers. Assembled here because the feed is what owns the kernel — the
   * registry and the hub are both behind this seam, and a component that reached
   * for them directly is how `/tools` came to render a demo list.
   */
  toolInventory?(): ToolEntry[]
  /**
   * Perform one management action on a tool server and report what happened.
   *
   * The registry's keys only record WHAT the user asked for (the reducer must
   * stay pure); this is the other end — the hub owns the child processes, so it
   * is the only thing that can actually switch one off, drop it, or restart it.
   *
   * Refusals come back as `{ ok: false, reason }` rather than as a rejection:
   * "you cannot delete a config-declared server" is a normal answer the user has
   * to READ, and a rejected promise would lose it in the console.
   */
  managePlugin?(
    op: 'toggle' | 'remove' | 'reload',
    id: string,
  ): Promise<{ ok: boolean; reason?: string }>
  /**
   * Declare a new tool server from the registry's one-line prompt.
   *
   * The draft is the HOST's shape (see plugin/server-draft) and this is where it
   * becomes a hub declaration: the feed owns both sides of that seam, so the
   * translation lives here rather than making the host import the ecosystem's
   * module.
   */
  addPlugin?(draft: ServerDraft & { autoLoad?: boolean }): Promise<{ ok: boolean; reason?: string }>

  /**
   * Release everything the feed owns. The kernel's plugin hub may hold CHILD
   * PROCESSES (a stdio MCP server); leaving without this orphans every one of
   * them, still holding their pipes. Reaping is async — the SDK closes stdin and
   * then signals — so this resolves once it is done. `cancel()` stops a run but
   * does not reap what is not running, so the two are separate calls.
   */
  dispose?(): Promise<void> | void
  /** Stop streaming and detach subscribers. */
  cancel(): void
}

/** Build the live feed from a real agent kernel. `config` defaults to `loadConfig()`. */
export function kernelFeed(config?: AppConfig): Feed {
  const cfg = config ?? loadConfig()
  // Runtime-switchable reasoning effort: the provider reads this through the
  // getter below, so a switch affects the very next request.
  let effort: Reasoning = cfg.llm.reasoningEffort
  // The App registers a provider for the restorable configuration; it is read at
  // save time, so a session always records the configuration in force for it.
  let sessionConfig: (() => SessionConfig) | null = null
  const subs = new Set<(e: AgentEvent) => void>()
  const pending = new Map<
    string,
    { resolve: (answer: string) => void; reject: (err: Error) => void }
  >()
  let controller: AbortController | null = null
  let sessionId: string | null = null
  let startedAt = 0
  let queue: ActionQueue | null = null

  const emit = (e: AgentEvent) => subs.forEach((cb) => cb(e))

  // The kernel is built with the sink ALREADY attached. Handing it over at
  // construction (rather than subscribing later) closes a real gap: a plugin
  // that fails during boot reported into a hub nobody was listening to, so the
  // failure was simply lost. Each status becomes a `pluginStatus` carrying the
  // whole row, which is what the registry draws.
  const kernel = createComposition(cfg, {
    reasoningEffort: () => effort,
    // The status is passed through VERBATIM — no translating `idle` into `boot`.
    // The row is what the registry draws, and the lifecycle word is only read by
    // mounted-UI consumers, so an idle server is reported as idle rather than
    // mislabelled as starting up.
    onPluginStatus: (s) =>
      emit({ type: 'pluginStatus', uiId: s.id, lifecycle: s.state, server: toServerRow(s) }),
  })

  return {
    metrics() {
      // The values the kernel will ACTUALLY use (config, not a UI default).
      return { model: cfg.llm.model, reasoning: effort, ctxCap: cfg.llm.contextTokens }
    },
    subscribe(cb) {
      subs.add(cb)
      // Late subscribers (and anyone reading only the event stream) still get the
      // real config values; the App already seeded its first frame via `metrics()`.
      // Regression: the chip used to show a hard-coded `reasoning: medium`, which
      // hid the fact that config defaulted to `off`.
      cb({
        type: 'metrics',
        metrics: { model: cfg.llm.model, reasoning: effort, ctxCap: cfg.llm.contextTokens },
      })
      return () => subs.delete(cb)
    },
    run(prompt) {
      if (controller) return // a run is already active
      controller = new AbortController()
      const q = new ActionQueue()
      queue = q
      if (!sessionId) {
        sessionId = newSessionId()
        startedAt = Date.now()
      }
      const messages: RunParams['messages'] = []
      const params = {
        prompt,
        signal: controller.signal,
        messages,
        actionQueue: q,
        onHtl: (id: string) =>
          new Promise<string>((resolve, reject) => {
            pending.set(id, { resolve, reject })
          }),
        onTurnEnd: (snap: TurnSnapshot) => {
          // Bind the whole configuration to the session, not just the kernel's
          // half: the header line carries model / reasoning effort / chip order
          // / panes so reopening a conversation can restore how it was set up.
          let config: SessionConfig | undefined
          try {
            config = sessionConfig?.()
          } catch {
            /* a failing provider must never lose the transcript */
          }
          void saveSession(cfg.configDir, {
            meta: {
              id: sessionId!,
              title: titleFrom(snap.title),
              createdAt: startedAt,
              updatedAt: Date.now(),
              workspaceRoot: cfg.workspaceRoot,
              ...(config ? { config } : {}),
            },
            messages: snap.messages,
            blocks: snap.blocks,
          })
        },
      }
      void (async () => {
        for await (const e of kernel.run(params)) emit(e)
      })()
        .catch((err) => {
          emit({ type: 'state', state: 'err' })
          void err
        })
        .finally(() => {
          queue?.clear()
          queue = null
          controller = null
        })
    },
    queue(text) {
      queue?.push(text)
    },
    respond(id, answer) {
      const p = pending.get(id)
      if (!p) return
      p.resolve(answer)
      pending.delete(id)
    },
    setReasoning(next) {
      if (next === effort) return
      effort = next
      // Session-only: the switch changes what the kernel requests from the next
      // turn on, and is deliberately NOT written back to config.json.
      emit({ type: 'block', block: { kind: 'meta', text: `reasoning → ${next}` } })
      emit({ type: 'metrics', metrics: { reasoning: next } })
    },
    setSessionConfig(provider) {
      sessionConfig = provider
    },
    async sessions() {
      // Never throws: a broken or unreadable sessions dir means "nothing to
      // resume", not a failed boot.
      try {
        return await listSessions(cfg.configDir)
      } catch {
        return []
      }
    },
    async session(id) {
      try {
        const file = await loadSession(cfg.configDir, id)
        if (!file) return null
        return { blocks: file.blocks, title: file.meta.title }
      } catch {
        return null
      }
    },
    cancel() {
      // Reject any pending HITL so the kernel's awaits unwedge instead of hanging.
      for (const { reject } of pending.values()) reject(new Error('aborted'))
      pending.clear()
      controller?.abort() // do NOT clear subs — a later run() reuses them
    },
    dispose() {
      // Cancel first: a run in flight would otherwise be left holding a tool call
      // into a server we are about to kill.
      for (const { reject } of pending.values()) reject(new Error('aborted'))
      pending.clear()
      controller?.abort()
      subs.clear()
      // The hub owns any plugin child processes. It is idempotent, and it must be
      // AWAITED — the SDK ends stdin and then signals, so exiting as soon as this
      // returns would race the reap and orphan the servers it was closing.
      return kernel.plugins.dispose()
    },
    pluginServers() {
      return kernel.plugins.status().map(toServerRow)
    },
    toolInventory() {
      return buildToolInventory({
        // The registry's list IS what the run advertises, so a tool appearing
        // here is callable right now — not merely declared somewhere.
        tools: kernel.registry.list(),
        servers: kernel.plugins.status().map(toServerRow),
      })
    },
    async addPlugin(draft) {
      try {
        const hub = kernel.plugins
        hub.addServer({
          id: draft.id,
          name: draft.name,
          transport: draft.transport,
          ...(draft.command ? { command: draft.command } : {}),
          ...(draft.args ? { args: draft.args } : {}),
          ...(draft.url ? { url: draft.url } : {}),
          // A plugin that ships its own server wants it LIVE at boot, not parked
          // until something asks for its tools; without this the flag never
          // crosses the seam and `autoLoad` is inert again.
          ...(draft.autoLoad ? { autoLoad: true } : {}),
          // Declared from the TUI, so it belongs to the program's own store —
          // 'config' would claim the user wrote it into config.json and lock the
          // registry out of ever removing it again.
          origin: 'local',
        })
        // A declaration that asked for boot is starting right now. Waiting for it
        // is what lets the PLUGIN tell its user whether its server came up — a
        // panel that says `idle` while the process is dying is a lie.
        await hub.startAutoLoad()
        const state = hub.status().find((s) => s.id === draft.id)
        if (state?.state === 'error') return { ok: false, reason: state.error ?? 'failed to start' }
        return { ok: true }
      } catch (err) {
        return { ok: false, reason: err instanceof Error ? err.message : String(err) }
      }
    },
    async managePlugin(op, id) {
      const hub = kernel.plugins
      if (!hub.status().some((s) => s.id === id))
        return { ok: false, reason: `unknown plugin: ${id}` }
      try {
        if (op === 'toggle') {
          // The direction is resolved HERE, next to the state it reads: the
          // reducer records the intent to toggle, not the value it should become,
          // so two keys pressed on one row can never both mean "off".
          hub.setEnabled(id, !hub.status().find((s) => s.id === id)!.enabled)
          return { ok: true }
        }
        if (op === 'remove') return hub.removeServer(id)
        return await hub.reload(id)
      } catch (err) {
        // `reload` throws for an unknown id and the transport can throw on a
        // refused spawn. Either way the user asked for something and it did not
        // happen, so it comes back as a refusal rather than as a crash.
        return { ok: false, reason: err instanceof Error ? err.message : String(err) }
      }
    },
  }
}

/**
 * The hub's status, in the shape the UI renders.
 *
 * Takes a STRUCTURAL view rather than importing the hub's `ServerStatus`: the
 * feed is the UI's side of the seam and the hub is the plugin ecosystem's own
 * module, so naming its type here would be the coupling the whole plugin design
 * exists to avoid. The hub's real status satisfies this shape without knowing
 * about it.
 *
 * The copy is defensive: a later mutation of the hub's state must not
 * retroactively change a row the registry is already drawing.
 */
function toServerRow(s: {
  id: string
  name: string
  transport: string
  state: ServerRow['state']
  toolCount: number
  pids: number[]
  enabled: boolean
  origin: string
  error?: string
}): ServerRow {
  return {
    id: s.id,
    name: s.name,
    transport: s.transport,
    state: s.state,
    toolCount: s.toolCount,
    pids: [...s.pids],
    enabled: s.enabled,
    origin: s.origin,
    ...(s.error ? { error: s.error } : {}),
  }
}
