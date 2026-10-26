import type { AgentEvent, ContextStats } from './events.js'
import { randomUUID } from 'node:crypto'
import { loadConfig } from '../config/index.js'
import type { AppConfig } from '../config/index.js'
import { createComposition } from '../agent/composition.js'
import { resolveShellTarget } from '../agent/shell-target.js'
import { ActionQueue } from '../agent/action-queue.js'
import {
  saveSession,
  newSessionId,
  titleFrom,
  listSessions,
  loadSession,
  repairedTranscript,
} from '../local/history.js'
import type { SessionMeta } from '../local/history.js'
import type { RunParams, TurnSnapshot } from '../agent/types.js'
import type { Scheduler } from '../agent/scheduler.js'
import {
  isReasoningLevel,
  type Reasoning,
  type StreamBlock,
  type TopMetrics,
} from '../ui-state/model.js'
import type { SessionConfig } from '../config/session-config.js'
import type { ServerRow } from '../plugin/model.js'
import { buildToolInventory } from '../input/toolIndex.js'
import type { ToolEntry } from '../input/toolIndex.js'
import type { ServerDraft } from '../plugin/server-draft.js'
import type { ModuleHandle } from '../plugin/module-handle.js'
import { createToolHandle } from '../plugin/tool-handle.js'
import type { ToolHandle } from '../plugin/tool-handle.js'
import type { ModuleRegistry, ModuleStatus } from '../core/registry.js'
import type { ModuleGroupSpec } from '../core/bootstrap.js'
import type { Connectors } from '../core/connectors.js'
import { staticModuleFallback } from '../core/modules/builtin.js'
import {
  compactNote,
  compactToTarget,
  estimateMessageTokens,
  estimateTokens,
  tokenCount,
} from '../agent/context.js'
import {
  applyModelSummary,
  compressContextExtractively,
  isSummaryMessage,
  modelCompressContext,
  recentStartForTokens,
  safeRecentStart,
  type ContextSummary,
  type ContextSummaryPort,
} from '../agent/context-summary.js'
import { resolveLlm } from '../agent/llm.js'
import { saveConfig } from '../config/index.js'
import { readProviders, activeProvider } from '../config/provider-choices.js'
import { probeRemoteModels } from '@waw/llm-compat'
import { readLlmFileBlock } from '../config/index.js'
import { setLeading, STREAM_LEADING } from '../stream/leading.js'
import { applyTheme } from '../theme.js'
import { normalizeAssistantMarkdown } from '../lib/normalize-markdown.js'
import type { CompactReport } from '../agent/context.js'
import type { LlmMessage } from '@waw/llm-compat'
import type { CompositionMode, RuntimeConfig } from '../agent/composition.js'
import type { ConfigPatch } from '../config/index.js'

/**
 * The result of a manual `/compact`. `note` is the one user-facing sentence;
 * `reason` distinguishes "nothing to do" from "the module is off" and from
 * "a run owns the history right now".
 */
export type CompactOutcome = {
  ok: boolean
  note: string
  report?: CompactReport
  reason?: 'busy' | 'disabled' | 'nothing' | 'pending' | 'error'
  compressing?: boolean
}

/**
 * The agent event feed — the frontend consumes `AgentEvent`s from here. The
 * agent's generated token/tool content is the BACKEND SERVICE's job (or, later,
 * the plugin/kernel ecosystem); this interface is the seam where that stream
 * plugs in. The default `kernelFeed()` builds a real kernel via
 * `createComposition(config)` so the app is driven by the agent runner.
 */
export interface Feed {
  /**
   * In-process timers behind `cmd::scheduler`. The feed attaches the dispatcher
   * (jobs start or enqueue a run); a host may inspect pending jobs.
   */
  scheduler: Scheduler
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
   * Apply LLM settings for the next run (desktop ModelPicker ↔ TUI config).
   * Updates in-memory cfg + runtime; optionally persists into config.json.
   */
  applyLlm?(patch: {
    model?: string
    baseUrl?: string
    apiKey?: string
    wireFormat?: string
    provider?: string
    contextTokens?: number
    /** Auto-compact high watermark as a fraction of contextTokens. */
    compactThreshold?: number
    persist?: boolean
  }): { ok: boolean; reason?: string }
  /**
   * Snapshot of the LLM side the host/desktop can display without reading files.
   */
  llmSnapshot?(): {
    model: string
    reasoning: Reasoning
    ctxCap: number
    activeProvider: string | null
    providers: Array<{ id: string; label?: string; model?: string; baseUrl: string }>
  }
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
  session?(id: string): Promise<{
    blocks: StreamBlock[]
    title: string
    contextStats?: ContextStats
  } | null>
  /**
   * Change configuration for the session. Settings read per call (shell, leading,
   * theme) take effect immediately; settings the kernel holds (provider, context
   * budget, compaction policy) land on the NEXT run, because rebuilding the kernel to
   * apply them would orphan every plugin child process.
   */
  reconfigure?(patch: ConfigPatch): {
    /** In force now. */
    applied: string[]
    /** In force from the next run. */
    nextRun: string[]
    /** Set when the config file could not be written. */
    saveError?: string
  }
  /**
   * Ask the ACTIVE provider which models it offers, and report what happened.
   *
   * Behind this seam because it is the only part of `/model` that needs the network,
   * the key and the auth style — all of which the feed owns. The panel opens without it
   * and extends its list when this resolves, so a slow or dead endpoint never delays the
   * command.
   *
   * `ok: false` with a reason is a DIFFERENT fact from an empty `models`: "the endpoint
   * did not answer" and "this provider offers nothing" need different words, and the
   * panel has no way to tell them apart from an empty array.
   */
  providerModels?(): Promise<{ ok: boolean; models: string[]; reason?: string }>
  /**
   * The settings the panel shows, read from the RUNTIME the kernel will use — not from
   * the constants the panel was built with. A panel that displays a default while the
   * session runs something else is claiming a state that is not true.
   */
  panelSettings?(): {
    shell: string
    leading: string
    autoCompact: string
    threshold: string
  }
  /**
   * Forget the CONVERSATION (the messages, not just the visible transcript).
   * Called by /new: without it the next run would keep talking to the old context.
   * Allocates a fresh session id immediately and returns it so HTTP clients
   * (desktop) can keep the sidebar id aligned with the JSONL file.
   */
  newSession?(): string
  /** Active in-memory session id (null before first run / after failed resume). */
  currentSessionId?(): string | null
  /**
   * Compact the conversation now and report what it did, or null when there was
   * nothing worth dropping. The other half of /compact.
   */
  compact?(): CompactReport | null
  /** The authoritative context snapshot for the active session. */
  contextStats?(): ContextStats | null
  /** Manual `/compact`, with a structured note and a distinguishable reason. */
  compactOutcome?(): Promise<CompactOutcome>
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
   * The module handle for a plugin named `name`.
   *
   * A function of the name, not one shared handle: the host tracks what each
   * plugin installed so unloading one removes exactly its own stages. The feed
   * owns the kernel and therefore the chains, so the App reaches them through
   * this seam rather than importing the composition.
   *
   * `undefined` when this feed has no module system — the loader then hands the
   * plugin an empty handle that refuses every insert and says so.
   */
  pluginModules?(name: string): ModuleHandle | undefined
  /**
   * The tool handle for a plugin named `name`, when this session has an ecosystem.
   *
   * Per plugin, and built here rather than in the plugin layer, because the hub
   * that will hold the handlers is the kernel's — a handle built anywhere else
   * would register tools nobody could call.
   */
  pluginTools?(name: string): ToolHandle | undefined
  /**
   * Drop every stage a plugin installed.
   *
   * Called by the loader on teardown, so it happens even for a plugin whose own
   * cleanup threw or was never returned.
   */
  dropPluginStages?(name: string): void
  /**
   * Take back every server a plugin declared — MCP and in-process alike.
   *
   * The last half of unloading a plugin, and the one that is invisible when it is
   * missing: a panel that disappears looks unloaded while its tools keep
   * answering. Reported as ids so a caller can say what went.
   */
  dropPluginServers?(name: string): string[]
  /**
   * Register the built-in modules into a registry the bootstrap owns.
   *
   * The bootstrap builds the registry, so it needs to know what the program is
   * made of when no manager supplies a set. The feed is what holds those parts
   * (the registry, the surface, the executor), so it is the only thing that can
   * describe them.
   */
  registerBuiltinModules?(into: ModuleRegistry): void
  /**
   * Take the module set the bootstrap produced as this session's own.
   *
   * The point of the whole exercise: until this lands, the composition's registry
   * is empty and the manager's list is a report rather than a fact. After it, the
   * set a user edited in `core-manager.plugin.mjs` is the set the program has.
   */
  adoptModules?(
    registry: ModuleRegistry,
    origin: { via: 'manager' | 'fallback'; reason: string; groups?: ModuleGroupSpec[] },
  ): void
  /**
   * What the program is made of, for `/modules`.
   *
   * Assembled here because the feed is what holds the registry, the chains and
   * the boot result — a component that reached for them would be reading three
   * things it does not own.
   */
  modulesView?(): {
    via: 'manager' | 'fallback'
    reason: string
    modules: ModuleStatus[]
    groups: ModuleGroupSpec[]
  }
  /** Turn one module on or off. Refusals come back with a reason. */
  setModuleEnabled?(id: string, on: boolean): { ok: boolean; reason?: string }
  /**
   * The capability surface, for a consumer that must honour a switch.
   *
   * The view layer needs this for markdown: normalization happens at render time
   * (`Stream.tsx`), so an off switch that only reached the agent path would leave
   * the text being rewritten anyway — a switch that looks off and is not.
   */
  connectors?(): Connectors | undefined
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
  addPlugin?(
    draft: ServerDraft & { autoLoad?: boolean; declaredBy?: string },
  ): Promise<{ ok: boolean; reason?: string }>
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
export function kernelFeed(config?: AppConfig, opts: { mode?: CompositionMode } = {}): Feed {
  const cfg = config ?? loadConfig()
  // Runtime-switchable reasoning effort: the provider reads this through the
  // getter below, so a switch affects the very next request.
  let effort: Reasoning = isReasoningLevel(cfg.llm.reasoningEffort)
    ? cfg.llm.reasoningEffort
    : 'off'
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
  /**
   * The conversation the MODEL sees, for the whole session.
   *
   * One array, not one per run: a run appends to it and the next run continues from
   * it, which is what gives the agent memory across submissions. It is the same array
   * the session file records, so a resume can hand it back.
   */
  let history: LlmMessage[] = []
  /**
   * Saved transcripts, keyed by session.
   *
   * The runner's `snap.blocks` covers ONE run only, while history accumulates
   * across runs. A single global array lost earlier runs AND let a run that was
   * still finishing write into whichever session the user had switched to.
   */
  const transcripts = new Map<string, StreamBlock[]>()
  /**
   * Session writes are serialized. Progress checkpoints can overlap (a large
   * transcript takes a moment to encode), and an older snapshot finishing last
   * would truncate the file back to an earlier state.
   */
  let sessionSaveChain: Promise<unknown> = Promise.resolve()
  const transcriptFor = (id: string): StreamBlock[] => {
    let list = transcripts.get(id)
    if (!list) {
      list = []
      transcripts.set(id, list)
    }
    return list
  }
  let queue: ActionQueue | null = null

  /** Background model-summary task (one session at a time on this host). */
  type SummaryTask = {
    sessionId: string
    version: number
    recentStart: number
    startedAt: number
    abort: AbortController
    promise: Promise<ContextSummary | null>
    result: ContextSummary | null
    /** The summary request failed; the next run should fall back in place. */
    failed: boolean
  }
  let summaryTask: SummaryTask | null = null
  /** Bumped whenever the history is replaced/spliced outside a run. */
  let historyVersion = 0
  /** The history currently in force is (partly) a summary. */
  let compressed = false
  let lastStats: ContextStats | null = null

  const emit = (
    e: AgentEvent,
    forSession: string | null = sessionId,
    forRequest?: string,
  ): void => {
    // Stamp every event with the conversation/run it belongs to. A run outlives
    // the UI's selection (the user may open another session while it works), so
    // the consumer cannot infer ownership from "whatever is active now".
    const tagged = {
      ...e,
      sessionId: forSession ?? undefined,
      ...(forRequest ? { requestId: forRequest } : {}),
    } as AgentEvent
    subs.forEach((cb) => cb(tagged))
  }

  /**
   * Which module set is in force, and why.
   *
   * Starts as `fallback` with no reason, which is the honest initial state: until
   * a manager is adopted, whatever is registered came from the built-ins.
   */
  let bootOrigin: { via: 'manager' | 'fallback'; reason: string } = { via: 'fallback', reason: '' }
  /**
   * The manager's groupings, as it declared them.
   *
   * Empty until a manager supplies them. NOT hard-coded here: a grouping in
   * source would be a second statement of a fact that belongs to the manager,
   * and the two could disagree — which is the coupling this whole design is
   * about avoiding.
   */
  let moduleGroups: ModuleGroupSpec[] = []

  // The kernel is built with the sink ALREADY attached. Handing it over at
  // construction (rather than subscribing later) closes a real gap: a plugin
  // that fails during boot reported into a hub nobody was listening to, so the
  // failure was simply lost. Each status becomes a `pluginStatus` carrying the
  // whole row, which is what the registry draws.
  /**
   * What the next run will actually use. The composition reads this at the start of
   * every run, so /config can change the provider or the compaction policy without
   * rebuilding the kernel — which would recreate the plugin hub and orphan every
   * plugin child process the session had started.
   */
  /** The compaction capability, read per call so a module switch is honoured. */
  const compactionEnabled = (): boolean => kernel.connectors.compaction.enabled()

  /**
   * The runner's view of the background summary. `take()` is the only way a
   * completed summary enters the history; `invalidate()` is what any other
   * splice calls first so a task built against the old array cannot land later.
   */
  const summaryPort: ContextSummaryPort = {
    take() {
      const task = summaryTask
      if (!task || !task.result) return null
      if (task.sessionId !== sessionId || task.version !== historyVersion) {
        task.abort.abort()
        summaryTask = null
        return null
      }
      const result = task.result
      summaryTask = null
      historyVersion += 1
      compressed = true
      return result
    },
    invalidate() {
      if (!summaryTask) return
      summaryTask.abort.abort()
      summaryTask = null
      historyVersion += 1
    },
  }

  const summaryActive = (): boolean => summaryTask !== null && !summaryTask.failed

  const thresholdTokens = (): number =>
    Math.max(0, Math.floor(runtime.contextTokens * runtime.compactThreshold))

  function statsSnapshot(over: Partial<ContextStats> = {}): ContextStats {
    return {
      usedTokens: estimateMessageTokens(history),
      limitTokens: runtime.contextTokens,
      thresholdTokens: thresholdTokens(),
      compressed,
      compressing: summaryActive(),
      enabled: compactionEnabled(),
      ...over,
    }
  }

  function emitStats(
    over: Partial<ContextStats> = {},
    forSession: string | null = sessionId,
    forRequest?: string,
  ): ContextStats {
    const stats = statsSnapshot(over)
    lastStats = stats
    emit({ type: 'context_stats', ...stats }, forSession, forRequest)
    return stats
  }

  function abortSummary(): void {
    if (!summaryTask) return
    summaryTask.abort.abort()
    summaryTask = null
    historyVersion += 1
  }

  /** Switching conversations stops work that belongs to the old one. */
  function stopActiveRun(): void {
    controller?.abort()
    controller = null
    queue?.clear()
    queue = null
  }

  /**
   * Start a background summary when the next prompt would cross the soft
   * threshold. Deliberately does NOT await: the current run keeps the full
   * history, and the next `run()` consumes the result.
   */
  function startSummary(prompt: string): void {
    if (!compactionEnabled() || !runtime.autoCompact || runtime.compactionMode !== 'summary') return
    if (summaryTask || !sessionId || runtime.contextTokens <= 0) return
    const used = estimateMessageTokens(history) + estimateTokens(prompt)
    if (used <= thresholdTokens()) return
    const recentTokens = Math.max(1, Math.floor(thresholdTokens() * 0.2))
    const recentStart = safeRecentStart(history, recentStartForTokens(history, recentTokens))
    if (recentStart <= 0) return
    const older = history.slice(0, recentStart)
    if (older.length === 0) return

    const abort = new AbortController()
    const version = historyVersion
    const task: SummaryTask = {
      sessionId,
      version,
      recentStart,
      startedAt: Date.now(),
      abort,
      promise: Promise.resolve(null),
      result: null,
      failed: false,
    }
    task.promise = modelCompressContext(runtime.llm, older, { signal: abort.signal })
      .then((r) => {
        if (!r.compressed || abort.signal.aborted || task.version !== historyVersion) return null
        task.result = { summary: r.summary, recentStart, version }
        return task.result
      })
      .catch(() => null)
      .finally(() => {
        // Keep the failed task until the next run consumes it: that run is where
        // the synchronous extractive fallback can still fold the history. It is
        // excluded from `compressing` so the spinner stops immediately.
        if (!task.result && summaryTask === task) {
          task.failed = true
          emitStats({ compressing: false, reason: 'fallback' })
        }
      })
    summaryTask = task
    emitStats({ compressing: true, reason: 'threshold' })
  }

  /**
   * Wait for a pending summary (bounded), apply it, or fall back to the
   * synchronous extractive pass. Called at the start of the next run only.
   */
  async function consumeSummary(): Promise<void> {
    const task = summaryTask
    if (!task) return
    emitStats({ compressing: !task.failed, reason: 'threshold' })
    let timedOut = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true
        resolve(null)
      }, 20_000)
    })
    const result = await Promise.race([task.promise, timeout])
    if (timer) clearTimeout(timer)
    if (summaryTask === task) summaryTask = null
    if (timedOut) task.abort.abort()

    if (result && task.version === historyVersion) {
      const report = applyModelSummary(history, result.summary, {
        recentStart: result.recentStart,
        contextLimitTokens: runtime.contextTokens,
      })
      if (report) {
        compressed = true
        historyVersion += 1
        emitStats({
          usedTokens: estimateMessageTokens(history),
          compressed: true,
          compressing: false,
          reason: 'summary-ready',
        })
        return
      }
    }

    const report = compressContextExtractively(history, {
      thresholdTokens: thresholdTokens(),
      contextLimitTokens: runtime.contextTokens,
    })
    if (report) {
      compressed = true
      historyVersion += 1
      emitStats({
        usedTokens: estimateMessageTokens(history),
        compressed: true,
        compressing: false,
        reason: 'fallback',
      })
    } else {
      emitStats({ compressing: false })
    }
  }

  const runtime: RuntimeConfig = {
    llm: resolveLlm(cfg, () => effort),
    contextTokens: cfg.llm.contextTokens,
    autoCompact: cfg.llm.autoCompact ?? true,
    compactThreshold: cfg.llm.compactThreshold ?? 0.85,
    compactionMode: !cfg.stub && Boolean(cfg.llm.apiKey) ? 'summary' : 'extractive',
    contextSummary: summaryPort,
    hardLimitThreshold: 0.9,
    contextCompressed: false,
  }
  const kernel = createComposition(cfg, {
    mode: opts.mode ?? 'cli',
    reasoningEffort: () => effort,
    // The status is passed through VERBATIM — no translating `idle` into `boot`.
    // The row is what the registry draws, and the lifecycle word is only read by
    // mounted-UI consumers, so an idle server is reported as idle rather than
    // mislabelled as starting up.
    onPluginStatus: (s) =>
      emit({ type: 'pluginStatus', uiId: s.id, lifecycle: s.state, server: toServerRow(s) }),
    runtime,
    // The session file lives beside the config dir, which the FEED knows and the
    // composition does not — so the implementation is handed over rather than
    // reached for. Without it the connector has no sink and refuses every save
    // while reporting itself enabled, which is a real bug this had.
    sessionSink: (payload) => {
      const file = payload as Parameters<typeof saveSession>[1]
      sessionSaveChain = sessionSaveChain
        .then(async () => {
          await saveSession(cfg.configDir, file)
          try {
            const { upsertMetaSession } = await import('../local/meta-db.js')
            upsertMetaSession(cfg.configDir, file.meta)
          } catch {
            /* meta cache best-effort */
          }
        })
        .catch(() => undefined)
      return sessionSaveChain
    },
  })

  const api: Feed = {
    scheduler: kernel.scheduler,
    metrics() {
      // The values the kernel will ACTUALLY use (config, not a UI default).
      return {
        model: cfg.llm.model,
        reasoning: effort,
        ctxCap: cfg.llm.contextTokens,
        ctxUsed: estimateMessageTokens(history),
        compactAt: Math.round(runtime.compactThreshold * 100),
      }
    },
    contextStats() {
      return lastStats ?? statsSnapshot()
    },
    subscribe(cb) {
      subs.add(cb)
      // Late subscribers (and anyone reading only the event stream) still get the
      // real config values; the App already seeded its first frame via `metrics()`.
      // Regression: the chip used to show a hard-coded `reasoning: medium`, which
      // hid the fact that config defaulted to `off`.
      cb({
        type: 'metrics',
        metrics: {
          model: cfg.llm.model,
          reasoning: effort,
          ctxCap: cfg.llm.contextTokens,
          ctxUsed: estimateMessageTokens(history),
          compactAt: Math.round(runtime.compactThreshold * 100),
        },
      })
      const stats = statsSnapshot()
      lastStats = stats
      cb({ type: 'context_stats', sessionId: sessionId ?? undefined, ...stats })
      return () => subs.delete(cb)
    },
    run(prompt) {
      if (controller) return // a run is already active
      const runController = new AbortController()
      controller = runController
      const q = new ActionQueue()
      queue = q
      if (!sessionId) {
        sessionId = newSessionId()
        startedAt = Date.now()
      }
      // Capture BEFORE the async work: a later selection must not re-label this
      // run's events or save the transcript under a different conversation.
      const runSessionId = sessionId!
      const runStartedAt = startedAt
      const runRequestId = randomUUID()

      void (async () => {
        // A summary started by the previous run belongs to the history this run
        // is about to send. Wait for it (bounded) before taking the snapshot.
        await consumeSummary()
        if (runController.signal.aborted) return
        startSummary(prompt)
        runtime.contextCompressed = compressed
        emitStats(
          {
            usedTokens: estimateMessageTokens(history) + estimateTokens(prompt),
            compressed,
            compressing: summaryActive(),
            reason: 'run-start',
          },
          runSessionId,
          runRequestId,
        )

        // The session's own array, so this run continues the conversation instead
        // of starting a new one. Read AFTER consumeSummary: a merge may replace it.
        const messages: RunParams['messages'] = history
        /**
         * Write one snapshot of this session. `blocks` is the FULL transcript
         * (previous runs + the snapshot's own blocks); progress snapshots arrive
         * while the run streams, before the final `onTurnEnd`.
         */
        const persistRun = (snap: TurnSnapshot, blocks: StreamBlock[]): void => {
          // Bind the whole configuration to the session, not just the kernel's
          // half: the header line carries model / reasoning effort / chip order
          // / panes so reopening a conversation can restore how it was set up.
          let config: SessionConfig | undefined
          try {
            config = sessionConfig?.()
          } catch {
            /* a failing provider must never lose the transcript */
          }
          // Through the CONNECTOR, so turning the session module off stops the
          // log rather than leaving this call site running. The result is not
          // reported to the transcript: the user turned it off deliberately, and
          // a note per turn would be noise about a decision they made.
          kernel.connectors.session.save({
            meta: {
              id: runSessionId,
              title: titleFrom(snap.title),
              createdAt: runStartedAt,
              updatedAt: Date.now(),
              workspaceRoot: cfg.workspaceRoot,
              ...(config ? { config } : {}),
            },
            messages: snap.messages,
            blocks,
          })
        }
        const params = {
          prompt,
          sessionId: runSessionId,
          signal: runController.signal,
          messages,
          actionQueue: q,
          onHtl: (id: string) =>
            new Promise<string>((resolve, reject) => {
              pending.set(id, { resolve, reject })
            }),
          /**
           * Checkpoints keep the session resumable (and make a first turn appear
           * on disk at all) if the host is killed or WAW is restarted mid-run.
           */
          onProgress: (snap: TurnSnapshot) =>
            persistRun(snap, [...transcriptFor(runSessionId), ...snap.blocks]),
          onTurnEnd: (snap: TurnSnapshot) => {
            // The runner only knows the current run's blocks. Append them to THIS
            // session's transcript, even if the UI moved on to another session.
            const savedTranscript = [...transcriptFor(runSessionId), ...snap.blocks]
            transcripts.set(runSessionId, savedTranscript)
            persistRun(snap, savedTranscript)
          },
        }
        for await (const e of kernel.run(params)) emit(e, runSessionId, runRequestId)
        emitStats({ compressing: summaryActive(), reason: 'run' }, runSessionId, runRequestId)
      })()
        .catch((err) => {
          emit({ type: 'state', state: 'err' }, runSessionId, runRequestId)
          void err
        })
        .finally(() => {
          if (queue === q) {
            q.clear()
            queue = null
          }
          if (controller === runController) controller = null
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
    applyLlm(patch) {
      const notes: string[] = []
      // A summary is built against the provider/model/recent split in force when
      // it started. Any of these changing makes its result the wrong answer.
      if (
        patch.provider ||
        patch.model ||
        patch.baseUrl ||
        patch.apiKey !== undefined ||
        patch.wireFormat ||
        patch.contextTokens !== undefined ||
        patch.compactThreshold !== undefined
      ) {
        abortSummary()
      }
      if (patch.provider) {
        const list = readProviders(readLlmFileBlock(cfg.configDir))
        const chosen = list.providers.find((p) => p.id === patch.provider)
        if (!chosen) return { ok: false, reason: 'unknown provider: ' + patch.provider }
        Object.assign(cfg.llm, {
          model: chosen.model ?? cfg.llm.model,
          wireFormat: chosen.wireFormat,
          ...(chosen.baseUrl ? { baseUrl: chosen.baseUrl } : {}),
          ...(chosen.apiKey ? { apiKey: chosen.apiKey } : {}),
        })
        notes.push('provider (' + chosen.id + ')')
      }
      if (patch.model) {
        cfg.llm.model = patch.model
        notes.push(`model (${patch.model})`)
      }
      if (patch.baseUrl) {
        cfg.llm.baseUrl = patch.baseUrl
        notes.push('baseUrl')
      }
      if (patch.apiKey !== undefined) {
        cfg.llm.apiKey = patch.apiKey
        notes.push('apiKey')
      }
      if (patch.wireFormat) {
        cfg.llm.wireFormat = patch.wireFormat as AppConfig['llm']['wireFormat']
        notes.push('wireFormat')
      }
      if (patch.contextTokens !== undefined) {
        cfg.llm.contextTokens = patch.contextTokens
        runtime.contextTokens = patch.contextTokens
        notes.push('contextTokens')
      }
      if (patch.compactThreshold !== undefined) {
        const next = Math.min(0.85, Math.max(0.1, patch.compactThreshold))
        cfg.llm.compactThreshold = next
        runtime.compactThreshold = next
        notes.push(`compact@${Math.round(next * 100)}%`)
      }
      runtime.llm = resolveLlm(cfg, () => effort)
      if (patch.persist) {
        const list = readProviders(readLlmFileBlock(cfg.configDir))
        const active = patch.provider || list.active
        const providers = list.providers.map((p) =>
          p.id === active
            ? {
                ...p,
                ...(patch.model ? { model: patch.model } : {}),
                ...(patch.baseUrl ? { baseUrl: patch.baseUrl } : {}),
                ...(patch.apiKey !== undefined ? { apiKey: patch.apiKey } : {}),
                ...(patch.wireFormat
                  ? { wireFormat: patch.wireFormat as AppConfig['llm']['wireFormat'] }
                  : {}),
              }
            : p,
        )
        const saved = saveConfig(cfg.configDir, {
          llm: {
            ...(list.providers.length ? { active, providers } : {}),
            model: cfg.llm.model,
            ...(cfg.llm.baseUrl ? { baseUrl: cfg.llm.baseUrl } : {}),
            ...(cfg.llm.apiKey ? { apiKey: cfg.llm.apiKey } : {}),
            ...(cfg.llm.wireFormat ? { wireFormat: cfg.llm.wireFormat } : {}),
            contextTokens: cfg.llm.contextTokens,
            autoCompact: cfg.llm.autoCompact,
            compactThreshold: cfg.llm.compactThreshold,
          },
        })
        if (!saved.ok) return { ok: false, reason: saved.reason }
      }
      emit({
        type: 'metrics',
        metrics: { model: cfg.llm.model, ctxCap: cfg.llm.contextTokens },
      })
      emitStats({ reason: 'run' })
      if (notes.length) {
        emit({
          type: 'block',
          block: { kind: 'meta', err: false, text: `llm → ${notes.join(', ')}（下一轮生效）` },
        })
      }
      return { ok: true }
    },
    llmSnapshot() {
      const list = readProviders(readLlmFileBlock(cfg.configDir))
      return {
        model: cfg.llm.model,
        reasoning: effort,
        ctxCap: cfg.llm.contextTokens,
        contextTokens: cfg.llm.contextTokens,
        compactThreshold: runtime.compactThreshold,
        activeProvider: list.active || null,
        providers: list.providers.map((p) => ({
          id: p.id,
          ...(p.label ? { label: p.label } : {}),
          ...(p.model ? { model: p.model } : {}),
          baseUrl: p.baseUrl,
        })),
      }
    },
    setSessionConfig(provider) {
      sessionConfig = provider
    },
    async sessions() {
      // Prefer metadata SQLite (no body). Fall back to JSONL headers.
      try {
        const { listMetaSessions, syncMetaSessionsFromJsonl } = await import('../local/meta-db.js')
        let rows = listMetaSessions(cfg.configDir)
        if (rows.length === 0) {
          await syncMetaSessionsFromJsonl(cfg.configDir)
          rows = listMetaSessions(cfg.configDir)
        }
        if (rows.length > 0) {
          return rows.map(({ id, title, createdAt, updatedAt, workspaceRoot }) => ({
            id,
            title,
            createdAt,
            updatedAt,
            workspaceRoot,
          }))
        }
        return await listSessions(cfg.configDir)
      } catch {
        try {
          return await listSessions(cfg.configDir)
        } catch {
          return []
        }
      }
    },
    async session(id) {
      try {
        const file = await loadSession(cfg.configDir, id)
        if (!file) return null
        // Adopt it: the next run continues THIS conversation (messages included), and
        // further turns append to the same session file. Restoring only the visible
        // transcript would bring the picture back without the memory of it.
        abortSummary()
        stopActiveRun()
        sessionId = file.meta.id
        startedAt = file.meta.createdAt
        history = file.messages
        // Repair sessions written before the transcript was accumulated: those
        // files kept every message but only the last run's blocks.
        const repaired = repairedTranscript(file.messages, file.blocks)
        transcripts.set(file.meta.id, repaired)
        historyVersion += 1
        compressed = file.messages.some(isSummaryMessage)
        const stats = emitStats({ compressed, compressing: false, reason: 'resume' })
        return { blocks: repaired, title: file.meta.title, contextStats: stats }
      } catch {
        return null
      }
    },
    reconfigure(patch) {
      // Settings read PER CALL take effect now; settings the kernel holds take effect
      // on the next run. The caller is told which, so the interface can say so.
      const applied: string[] = []
      const nextRun: string[] = []
      if (
        patch.provider ||
        patch.contextTokens !== undefined ||
        patch.autoCompact !== undefined ||
        patch.compactThreshold !== undefined
      ) {
        abortSummary()
      }

      if (patch.shell !== undefined) {
        // `runShell` resolves the shell from the environment on every call, so this
        // is in force for the very next tool call.
        process.env.WAW_SHELL_EXECUTABLE = patch.shell
        applied.push('shell')
      }
      if (patch.leading !== undefined) {
        // Reported only if it took: claiming a change that was refused is how a
        // panel ends up lying about what it did.
        if (setLeading(patch.leading)) applied.push('leading')
      }
      if (patch.theme) {
        if (applyTheme(patch.theme).length > 0) applied.push('theme')
      }
      if (patch.provider) {
        // Switching means llm.active points at a DIFFERENT entry of the catalogue the
        // file already holds — the panel CHOOSES a provider, it does not edit one. The
        // catalogue and the pointer are resolved into the single flat block the kernel
        // reads, so nothing downstream of config has to learn about lists.
        // The catalogue comes from the FILE, not from `cfg.llm`: that is the resolved
        // entry in force (a flat block), so reading the catalogue out of it would only
        // ever find the one provider the kernel is already using — and switching would
        // have nothing to switch to.
        const list = readProviders(readLlmFileBlock(cfg.configDir))
        const chosen = list.providers.find((p) => p.id === patch.provider)
        if (chosen) {
          Object.assign(cfg.llm, {
            model: chosen.model ?? cfg.llm.model,
            wireFormat: chosen.wireFormat,
            ...(chosen.baseUrl ? { baseUrl: chosen.baseUrl } : {}),
            ...(chosen.apiKey ? { apiKey: chosen.apiKey } : {}),
          })
          // Only the next run picks it up: the kernel holds the provider it resolved.
          runtime.llm = resolveLlm(cfg, () => effort)
          nextRun.push('provider (' + chosen.id + ')')
        } else {
          // A switch to an id that is not in the catalogue changed nothing, and saying
          // otherwise would have the panel report a switch that did not happen.
          return { applied, nextRun, saveError: 'unknown provider: ' + patch.provider }
        }
      }
      if (patch.contextTokens !== undefined) {
        cfg.llm.contextTokens = patch.contextTokens
        runtime.contextTokens = patch.contextTokens
        nextRun.push('context budget')
      }
      if (patch.autoCompact !== undefined) {
        cfg.llm.autoCompact = patch.autoCompact
        runtime.autoCompact = patch.autoCompact
      }
      if (patch.compactThreshold !== undefined) {
        const next = Math.min(0.85, Math.max(0.1, patch.compactThreshold))
        cfg.llm.compactThreshold = next
        runtime.compactThreshold = next
      }
      if (patch.autoCompact !== undefined || patch.compactThreshold !== undefined)
        nextRun.push('compaction')

      emitStats({ reason: 'run' })

      const saved = patch.persist ? saveConfig(cfg.configDir, patch.persist) : { ok: true as const }
      return { applied, nextRun, ...(saved.ok ? {} : { saveError: saved.reason }) }
    },
    panelSettings() {
      return {
        // The shell is read from the environment per tool call, so this IS the value in
        // force for the next one. Asked of the resolver rather than defaulted here:
        // the fallback is per-platform, and a literal 'pwsh' showed a Linux session a
        // setting it was not using.
        shell: resolveShellTarget().name,
        leading: String(STREAM_LEADING),
        autoCompact: runtime.autoCompact ? 'on' : 'off',
        threshold: Math.round(runtime.compactThreshold * 100) + '%',
      }
    },
    async providerModels() {
      const p = activeProvider(readProviders(readLlmFileBlock(cfg.configDir)))
      if (!p?.baseUrl) return { ok: false, models: [], reason: 'this provider has no endpoint' }
      const res = await probeRemoteModels({
        baseUrl: p.baseUrl,
        ...(p.apiKey ? { apiKey: p.apiKey } : {}),
        wireFormat: p.wireFormat,
      })
      // The probe answers `ok` for a reachable endpoint; a list it could not fetch comes
      // back with `error`, and that is what the panel shows instead of an empty list.
      return res.ok
        ? { ok: true, models: res.models.map((m) => m.id) }
        : { ok: false, models: [], reason: res.error ?? 'the endpoint did not answer' }
    },
    currentSessionId() {
      return sessionId
    },
    newSession() {
      // Forget the conversation as well as the transcript, or the next run would
      // quietly keep talking to the old one through the history array.
      // Allocate id now so HTTP clients (desktop) can keep sidebar id in sync —
      // otherwise the next /run invents a different id and resume forever 404s.
      abortSummary()
      stopActiveRun()
      sessionId = newSessionId()
      startedAt = Date.now()
      history = []
      transcripts.set(sessionId, [])
      historyVersion += 1
      compressed = false
      lastStats = null
      emitStats({ usedTokens: 0, compressed: false, compressing: false, reason: 'run-start' })
      return sessionId
    },
    compact() {
      // A run in flight owns the array; manual compaction must wait for it.
      if (controller || !compactionEnabled()) return null
      // A pending summary was built against the pre-compact history; the manual
      // splice would make it stale. Drop it before mutating.
      abortSummary()
      const report = kernel.connectors.compaction.extract
        ? kernel.connectors.compaction.extract(history, cfg.llm.contextTokens, 0)
        : compressContextExtractively(history, {
            // trigger=0: manual /compact always runs down to the target.
            thresholdTokens: 0,
            contextLimitTokens: cfg.llm.contextTokens,
          })
      if (report) {
        compressed = true
        historyVersion += 1
        emitStats({
          usedTokens: estimateMessageTokens(history),
          compressed: true,
          compressing: false,
          reason: 'manual',
        })
      }
      return report
    },
    async compactOutcome() {
      if (controller) {
        return { ok: false, reason: 'busy', note: '当前有对话在进行，请稍后再试' }
      }
      if (!compactionEnabled()) {
        return { ok: false, reason: 'disabled', note: '压缩模块已禁用，/compact 未执行' }
      }
      abortSummary()
      const report = kernel.connectors.compaction.extract
        ? kernel.connectors.compaction.extract(history, cfg.llm.contextTokens, 0)
        : compressContextExtractively(history, {
            thresholdTokens: 0,
            contextLimitTokens: cfg.llm.contextTokens,
          })
      if (report) {
        compressed = true
        historyVersion += 1
        emitStats({
          usedTokens: estimateMessageTokens(history),
          compressed: true,
          compressing: false,
          reason: 'manual',
        })
        return {
          ok: true,
          note: compactNote(report, cfg.llm.contextTokens, cfg.llm.compactThreshold),
          report,
          compressing: false,
        }
      }
      return {
        ok: true,
        reason: 'nothing',
        note: '无需压缩：上下文未超过阈值，或已无可压缩的工具结果',
        compressing: false,
      }
    },
    cancel() {
      // Reject any pending HITL so the kernel's awaits unwedge instead of hanging.
      for (const { reject } of pending.values()) reject(new Error('aborted'))
      pending.clear()
      controller?.abort() // do NOT clear subs — a later run() reuses them
      // Release the run slot now, not in the aborted run's finally: a user who
      // cancels and immediately sends again must not be silently ignored. The
      // finally block checks controller identity before clearing.
      controller = null
      queue?.clear()
      queue = null
    },
    dispose() {
      // Cancel first: a run in flight would otherwise be left holding a tool call
      // into a server we are about to kill.
      abortSummary()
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
        //
        // Through the GATE, so the inventory and the advertise path agree: a tool
        // whose module is off is neither offered to the model nor listed here.
        // They disagreed before — `/modules` read `shell off` while this listed
        // `shell::exec`, 7 of 7 — and an inventory that contradicts the switch is
        // worse than no inventory, because it is the screen a user checks.
        tools: kernel.registry.list().filter((t) => kernel.toolGate.offers(t.name)),
        servers: kernel.plugins.status().map(toServerRow),
      })
    },
    pluginModules(name) {
      // The bridge is the kernel's, so a plugin's inserts land in the chains the
      // RUNNER will use — not in a copy that only the plugin can see.
      return kernel.moduleBridge.handle(name)
    },
    pluginTools(name) {
      // Built against the KERNEL's hub, so a tool a plugin registers is in the
      // catalogue the run advertises from. The hub satisfies `LocalToolSink`
      // structurally — this is the seam, so neither layer names the other.
      //
      // One server per plugin, id-prefixed so a plugin-declared server can never
      // collide with one the user declared by hand.
      return createToolHandle({ plugin: name, serverId: `plugin:${name}`, sink: kernel.plugins })
    },
    dropPluginStages(name) {
      kernel.moduleBridge.removeAllFor(name)
    },
    dropPluginServers(name) {
      return kernel.plugins.removeServersOf(name)
    },
    registerBuiltinModules(into) {
      // The built-ins, described from what the feed actually holds — not from a
      // list in another file that could drift away from it.
      staticModuleFallback(into, {
        llm: kernel.modules.get('llm') ?? null,
        registry: kernel.registry,
        surface: kernel.surface,
        executor: kernel.executor,
        compaction: {
          compact: compactToTarget as never,
          extract: ((
            m: never[],
            cap: number,
            threshold?: number,
            opts?: { hardLimit?: boolean; modelSummary?: string },
          ) =>
            compressContextExtractively(m, {
              thresholdTokens: threshold ?? Math.floor(cap * 0.85),
              contextLimitTokens: cap,
              modelSummary: opts?.modelSummary,
              hardLimit: opts?.hardLimit,
            })) as never,
          count: tokenCount as never,
        },
        markdown: normalizeAssistantMarkdown,
        extern: kernel.plugins,
        hitl: null,
        shell: null,
        prompt: null,
        session: null,
      })
    },
    adoptModules(
      registry: ModuleRegistry,
      origin: { via: 'manager' | 'fallback'; reason: string; groups?: ModuleGroupSpec[] },
    ) {
      // Filled by REFERENCE, so the composition (which holds this same object)
      // sees the manager's set without being rebuilt — and rebuilding would
      // recreate the plugin hub and orphan every child process already started.
      try {
        kernel.modules.adopt(registry)
        // Remembered so `/modules` can say WHICH set is in force. Without it a
        // session on the fallback looks exactly like one on the manager, and the
        // user has no way to learn that the file they edited is not the file
        // that ran.
        bootOrigin = { via: origin.via, reason: origin.reason }
        // The groupings arrive WITH the set, because they are the manager's claim
        // about it — collecting them anywhere else would be a second opinion about
        // a fact that belongs to one place.
        moduleGroups = origin.groups ?? []
      } catch (err) {
        // Already has a set: a second bootstrap (a React double-invoke in dev)
        // must not be able to rearrange a running program's modules.
        emit({
          type: 'block',
          block: {
            kind: 'meta',
            err: false,
            text: `模块集未替换：${err instanceof Error ? err.message : String(err)}`,
          },
        })
      }
    },
    modulesView() {
      return {
        via: bootOrigin.via,
        reason: bootOrigin.reason,
        modules: kernel.modules.list(),
        // The groupings are the manager's claim about the set, so they arrive
        // with it rather than being hard-coded here — a grouping in source would
        // be a second, contradictable statement of the same fact.
        groups: moduleGroups,
      }
    },
    connectors() {
      return kernel.connectors as Connectors
    },
    setModuleEnabled(id, on) {
      const res = kernel.modules.setEnabled(id, on)
      // A refusal is a normal outcome, not an error: the required rule and the
      // dependency rule both live in the registry, and it is the only thing that
      // can answer. Passing the reason through keeps the wording in one place.
      if (id === 'compaction' && res.ok) {
        if (!on) abortSummary()
        emitStats({
          enabled: on,
          compressing: on ? summaryActive() : false,
          reason: on ? 'run' : 'disabled',
        })
      }
      return res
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
          // When a PLUGIN declared it, the ownership travels with it: unloading
          // that plugin must take the server back, which is only possible if the
          // hub was told whose it was.
          ...(draft.declaredBy ? { declaredBy: draft.declaredBy } : {}),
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

  // cmd::scheduler jobs fire through the SAME run slot as a user message: while
  // a run is active the task joins its ActionQueue (answered within the turn),
  // otherwise it starts a new run. A job created for another session is skipped
  // and says so — the host has one active conversation, and silently running it
  // here would put the wake-up in the wrong transcript.
  kernel.scheduler.setDispatcher((task, job) => {
    if (job.sessionId && job.sessionId !== sessionId) {
      job.note = 'session is not active; wake-up skipped'
      return
    }
    if (controller) queue?.push(task)
    else api.run(task)
  })
  return api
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
