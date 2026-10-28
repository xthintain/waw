import type { AgentEvent, ContextStats } from './events.js'
import { randomUUID } from 'node:crypto'
import { loadConfig } from '../config/index.js'
import type { AppConfig } from '../config/index.js'
import { createComposition } from '../agent/composition.js'
import { resolveShellTarget } from '../agent/shell-target.js'
import { ActionQueue } from '../agent/action-queue.js'
import {
  saveSession,
  titleFrom,
  listSessions,
  loadSession,
  repairedTranscript,
} from '../local/history.js'
import { resolveAttachments, resolveContentType } from '../local/attachments.js'
import type { SessionMeta, SessionRunInfo } from '../local/history.js'
import type { RunParams, TurnSnapshot } from '../agent/types.js'
import type { LlmMessage } from '@waw/llm-compat'
import { toServerRow } from '../plugin/server-row.js'
import {
  createSessionState,
  stateFor,
  type SessionState,
  type SummaryTask,
} from './session-state.js'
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
import type { PluginServices } from '../plugin/api.js'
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
  type ContextSummaryPort,
} from '../agent/context-summary.js'
import { resolveLlm, type LlmProvider } from '../agent/llm.js'
import { saveConfig } from '../config/index.js'
import {
  readProviders,
  activeProvider,
  resolvePersistTarget,
  writeProviders,
} from '../config/provider-choices.js'
import { probeRemoteModels } from '@waw/llm-compat'
import { readLlmFileBlock } from '../config/index.js'
import { setLeading, STREAM_LEADING } from '../stream/leading.js'
import { applyTheme } from '../theme.js'
import { normalizeAssistantMarkdown } from '../lib/normalize-markdown.js'
import type { CompactReport } from '../agent/context.js'
import type { CompositionMode, RuntimeConfig } from '../agent/composition.js'
import type { ConfigPatch } from '../config/index.js'
import { resolvePathAgainstRoots } from '../agent/tools/resolve-path.js'
import type { PresentRequestWire } from '../plugin/present-contract.js'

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
 * What a run may choose for itself.
 *
 * The web agent carries these on every `run` control message (`modelId`,
 * `reasoningEffort`), and the point is the same here: a run must not depend on a
 * process-wide pointer that another conversation can move while it is waiting on
 * the network. Anything omitted falls back to the session's default and then to
 * the config, which is what keeps the old `run(prompt)` call site unchanged.
 */
export interface RunOptions {
  /** The conversation this run belongs to; omitted means the active one. */
  sessionId?: string
  /**
   * A provider-row id from the catalogue, matching the web agent's `modelId`.
   * A value that matches no row is treated as a literal model name rather than
   * silently ignored — callers do send either.
   */
  modelId?: string
  /** A model name for this run only. */
  model?: string
  /** A catalogue row id for this run only (the desktop's spelling). */
  provider?: string
  reasoningEffort?: Reasoning
  /**
   * The history already ends with the turn to answer, so the kernel must not
   * append the prompt as another user message (regenerate does this: it keeps
   * the last user turn and re-runs it). The prompt is still used as the title
   * hint and as the run's identity.
   */
  suppressUserTurn?: boolean
  /**
   * Stored attachment ids for this turn (see `/attachments` on the host).
   *
   * Ids, not paths: the host is the only place that knows the attachment store,
   * and an id that no longer resolves is dropped rather than failing the turn.
   */
  attachmentIds?: string[]
}

/** What `feed.resume()` did — a stopped turn continued, a question re-asked, or nothing to do. */
export type ResumeOutcome = 'started' | 'awaiting_hitl' | 'nothing'

/** What `feed.regenerate()` did — a fresh run started, or there was no user turn. */
export type RegenerateOutcome = 'started' | 'nothing'

/**
 * The agent event feed — the frontend consumes `AgentEvent`s from here. The
 * agent's generated token/tool content is the BACKEND SERVICE's job (or, later,
 * the plugin/kernel ecosystem); this interface is the seam where that stream
 * plugs in. The default `kernelFeed()` builds a real kernel via
 * `createComposition(config)` so the app is driven by the agent runner.
 */
export interface Feed {
  /**
   * The capability a module provides, by id — `undefined` when it is absent.
   *
   * A narrow accessor rather than exposing the registry: the registry is the
   * composition's, and a consumer that needs the scheduler's timers (a test, the
   * host's session list) asks for exactly that instead of reaching into the
   * kernel. Same rule as `connectors()`: reach an optional capability through a
   * seam that honours the switch, not through the thing that happens to own it.
   */
  moduleApi<T>(id: string): T | undefined
  /** Subscribe to streamed events. Returns an unsubscribe function. */
  subscribe(cb: (e: AgentEvent) => void): () => void
  /**
   * The config-derived header values, readable SYNCHRONOUSLY so a consumer can
   * seed its first frame (no "boot lie" frame before the stream's metrics land).
   */
  metrics?(): Partial<TopMetrics>
  /**
   * Begin streaming the agent response for a prompt.
   *
   * One run per conversation: a second call for a session that is already
   * running is ignored rather than queued. Different conversations may run at
   * the same time — that is what the per-session state is for.
   */
  run(prompt: string, opts?: RunOptions): void
  /**
   * Enqueue a user message typed while a run is active. The running kernel
   * drains the queue at its next turn, batching consecutive entries into one
   * merged request, so the interjection is answered within the same run instead
   * of being dropped (web-agent's `type:'queue'` semantics).
   */
  queue(text: string, sessionId?: string): void
  /**
   * Reply to a pending HITL question. `sessionId` disambiguates when two
   * conversations ask at once; omitted means "whichever one owns this id".
   */
  respond(id: string, answer: string, sessionId?: string): void
  /**
   * Ask the human to pick from a gallery (`ui::present`).
   *
   * Emitted as a `hitl` event carrying the request; the answer arrives through
   * `respond(id, …)` as the gallery's JSON. The promise settles with the parsed
   * answer (the tool's result), or rejects when the run is aborted — a cancel
   * must unwedge the tool instead of leaving it parked forever.
   */
  askPresent(request: PresentRequestWire, signal: AbortSignal, sessionId?: string): Promise<unknown>
  /**
   * A fenced workspace file presented by `askPresent`, for the host's preview
   * route. Only while the request is pending: the model's `path` arguments are
   * not a general-purpose file server.
   */
  presentAsset(id: string, itemId: string): { path: string; mime: string } | null
  /**
   * Switch the reasoning effort for follow-up requests. The kernel reads it per
   * LLM call, so the next turn already uses the new level. Session-scoped: the
   * config file is never touched, so a restart returns to the configured level.
   */
  setReasoning?(effort: Reasoning, sessionId?: string): void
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
    providers: Array<{
      id: string
      label?: string
      model?: string
      baseUrl: string
      wireFormat?: string
    }>
    wireFormat?: string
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
   * Is this conversation already held in memory?
   *
   * The host asks before `session(id)`: loading a conversation that is already
   * open would replace its history — including a turn the model just wrote —
   * with what is on disk.
   */
  hasSession?(sessionId: string): boolean
  /**
   * Continue the turn that stopped, instead of starting a new one.
   *
   * Mirrors the web agent's `resume`: a run parked on a human answer re-asks the
   * question (the answer path then feeds the tool result and continues), and an
   * interrupted run continues from the history it already has. A conversation
   * this process has never opened is read from disk first.
   *
   * `'nothing'` means there is no stopped turn to continue — not an error.
   */
  resume?(sessionId?: string): Promise<ResumeOutcome>
  /**
   * Drop the last assistant turn and run the user turn that produced it again.
   *
   * The web agent's `regenerate`: the aborted run is awaited, history and
   * transcript are trimmed to the last user turn (inclusive), and a fresh run
   * answers it. `'nothing'` when there is no user turn to regenerate.
   */
  regenerate?(sessionId?: string, opts?: RunOptions): Promise<RegenerateOutcome>
  /**
   * Compact the conversation now and report what it did, or null when there was
   * nothing worth dropping. The other half of /compact.
   */
  compact?(sessionId?: string): CompactReport | null
  /** The authoritative context snapshot for the active session. */
  contextStats?(): ContextStats | null
  /** Manual `/compact`, with a structured note and a distinguishable reason. */
  compactOutcome?(sessionId?: string): Promise<CompactOutcome>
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
   * The non-UI half of a plugin's API — prompt sections, the live model, the
   * session's identity.
   *
   * Per plugin because contributions must be attributable. The loader adds
   * `store` and `timers` itself; the event stream is attached by whoever holds
   * the feed's `subscribe`, which is why it is not here.
   */
  pluginServices?(name: string): Partial<PluginServices>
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
  /**
   * Stop the active conversation's run, or the named one's.
   *
   * Cancelling a conversation does not touch any other run: with one run per
   * session, "cancel" must mean the run the caller is looking at, not the
   * process's only run. Subscribers stay subscribed.
   */
  cancel(sessionId?: string): void
}

/**
 * What the model is told when a stopped turn is continued.
 *
 * The same wording the web agent appends on resume: the history is intact, but
 * an answer was cut off mid-way, so the model needs to be told to finish it
 * rather than start over.
 */
const CONTINUE_HINT = '[系统] 上次生成被中断，请基于已有上下文继续完成回答。'

/** The message an `error` event carries, whether or not the throw was an Error. */
function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** The text of a user message, whether it is a string or (vision) content parts. */
function userText(message: LlmMessage): string {
  if (message.role !== 'user') return ''
  const content = message.content
  if (typeof content === 'string') return content
  return content
    .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
    .map((part) => part.text)
    .join('\n')
}

/**
 * Does this stored transcript end in a turn that never finished?
 *
 * The runner's `close` divider is streamed but never persisted, so the blocks
 * alone cannot answer this — the session header's `run` record is what says
 * whether the last turn completed. Kept as a named predicate because `resume`
 * and the session loader must agree on the same three resumable states.
 */
function resumableStatus(
  status: SessionRunInfo['status'] | undefined,
): status is 'running' | 'awaiting_hitl' | 'interrupted' {
  return status === 'running' || status === 'awaiting_hitl' || status === 'interrupted'
}

/** History up to and including the last user turn — what regenerate re-runs. */
function trimToLastUserTurn(messages: LlmMessage[]): LlmMessage[] | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === 'user') return messages.slice(0, i + 1)
  }
  return null
}

/** Transcript up to and including the last user block, so a re-run does not duplicate it. */
function trimBlocksToLastUserTurn(blocks: StreamBlock[]): StreamBlock[] {
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    if (blocks[i]?.kind === 'user') return blocks.slice(0, i + 1)
  }
  return []
}

/** Build the live feed from a real agent kernel. `config` defaults to `loadConfig()`. */
export function kernelFeed(config?: AppConfig, opts: { mode?: CompositionMode } = {}): Feed {
  const cfg = config ?? loadConfig()
  // Runtime-switchable reasoning effort: the provider reads this through the
  // getter below, so a switch affects the very next request. It is the
  // PROCESS default; a conversation may carry its own (`state.reasoning`) and a
  // run may override both.
  let effort: Reasoning = isReasoningLevel(cfg.llm.reasoningEffort)
    ? cfg.llm.reasoningEffort
    : 'off'
  // The App registers a provider for the restorable configuration; it is read at
  // save time, so a session always records the configuration in force for it.
  let sessionConfig: (() => SessionConfig) | null = null
  const subs = new Set<(e: AgentEvent) => void>()
  /**
   * Every conversation this process knows about, and which one the UI is on.
   *
   * A run captures its `SessionState` at start rather than re-reading "the
   * active one" after each await, so switching conversations (or cancelling one)
   * cannot redirect a run that is still working. The web agent's
   * `activeRuns: Map<requestId, run>` is the same idea one level down.
   */
  const states = new Map<string, SessionState>()
  let activeId: string | null = null
  const activeState = (): SessionState | null => (activeId ? (states.get(activeId) ?? null) : null)
  /** The state a caller means: the named one, else the active one, else a new one. */
  const stateForCall = (id?: string): SessionState => {
    if (id) return stateFor(states, id)
    const current = activeState()
    if (current) return current
    const created = createSessionState()
    states.set(created.id, created)
    activeId = created.id
    return created
  }
  /**
   * Session writes are serialized. Progress checkpoints can overlap (a large
   * transcript takes a moment to encode), and an older snapshot finishing last
   * would truncate the file back to an earlier state.
   */
  let sessionSaveChain: Promise<unknown> = Promise.resolve()

  const emit = (e: AgentEvent, forSession: string | null = activeId, forRequest?: string): void => {
    // Stamp every event with the conversation/run it belongs to. A run outlives
    // the UI's selection (the user may open another session while it works), so
    // the consumer cannot infer ownership from "whatever is active now".
    const tagged = {
      ...e,
      sessionId: forSession || undefined,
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
   *
   * One port per RUN, bound to the conversation that run belongs to. Two
   * conversations summarizing at once used to overwrite one another's task.
   */
  const summaryPortFor = (state: SessionState): ContextSummaryPort => ({
    take() {
      const task = state.summaryTask
      if (!task || !task.result) return null
      if (task.sessionId !== state.id || task.version !== state.historyVersion) {
        task.abort.abort()
        state.summaryTask = null
        return null
      }
      const result = task.result
      state.summaryTask = null
      state.historyVersion += 1
      state.compressed = true
      return result
    },
    invalidate() {
      if (!state.summaryTask) return
      state.summaryTask.abort.abort()
      state.summaryTask = null
      state.historyVersion += 1
    },
  })

  const summaryActive = (state: SessionState): boolean =>
    state.summaryTask !== null && !state.summaryTask.failed

  const thresholdTokens = (): number =>
    Math.max(0, Math.floor(runtime.contextTokens * runtime.compactThreshold))

  function statsSnapshot(state: SessionState, over: Partial<ContextStats> = {}): ContextStats {
    return {
      usedTokens: estimateMessageTokens(state.history),
      limitTokens: runtime.contextTokens,
      thresholdTokens: thresholdTokens(),
      compressed: state.compressed,
      compressing: summaryActive(state),
      enabled: compactionEnabled(),
      ...over,
    }
  }

  function emitStats(
    state: SessionState,
    over: Partial<ContextStats> = {},
    forRequest?: string,
  ): ContextStats {
    const stats = statsSnapshot(state, over)
    state.lastStats = stats
    emit({ type: 'context_stats', ...stats }, state.id, forRequest)
    return stats
  }

  function abortSummary(state: SessionState): void {
    if (!state.summaryTask) return
    state.summaryTask.abort.abort()
    state.summaryTask = null
    state.historyVersion += 1
  }

  /** Stop the run that owns this conversation (and only that one). */
  function stopRun(state: SessionState): void {
    state.controller?.abort()
    state.controller = null
    state.queue?.clear()
    state.queue = null
  }

  /**
   * Start a background summary when the next prompt would cross the soft
   * threshold. Deliberately does NOT await: the current run keeps the full
   * history, and the next `run()` consumes the result.
   */
  function startSummary(state: SessionState, prompt: string): void {
    if (!compactionEnabled() || !runtime.autoCompact || runtime.compactionMode !== 'summary') return
    if (state.summaryTask || runtime.contextTokens <= 0) return
    const used = estimateMessageTokens(state.history) + estimateTokens(prompt)
    if (used <= thresholdTokens()) return
    const recentTokens = Math.max(1, Math.floor(thresholdTokens() * 0.2))
    const recentStart = safeRecentStart(
      state.history,
      recentStartForTokens(state.history, recentTokens),
    )
    if (recentStart <= 0) return
    const older = state.history.slice(0, recentStart)
    if (older.length === 0) return

    const abort = new AbortController()
    const version = state.historyVersion
    const task: SummaryTask = {
      sessionId: state.id,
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
        if (!r.compressed || abort.signal.aborted || task.version !== state.historyVersion)
          return null
        task.result = { summary: r.summary, recentStart, version }
        return task.result
      })
      .catch(() => null)
      .finally(() => {
        // Keep the failed task until the next run consumes it: that run is where
        // the synchronous extractive fallback can still fold the history. It is
        // excluded from `compressing` so the spinner stops immediately.
        if (!task.result && state.summaryTask === task) {
          task.failed = true
          emitStats(state, { compressing: false, reason: 'fallback' })
        }
      })
    state.summaryTask = task
    emitStats(state, { compressing: true, reason: 'threshold' })
  }

  /**
   * Wait for a pending summary (bounded), apply it, or fall back to the
   * synchronous extractive pass. Called at the start of the next run only.
   */
  async function consumeSummary(state: SessionState): Promise<void> {
    const task = state.summaryTask
    if (!task) return
    emitStats(state, { compressing: !task.failed, reason: 'threshold' })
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
    if (state.summaryTask === task) state.summaryTask = null
    if (timedOut) task.abort.abort()

    if (result && task.version === state.historyVersion) {
      const report = applyModelSummary(state.history, result.summary, {
        recentStart: result.recentStart,
        contextLimitTokens: runtime.contextTokens,
      })
      if (report) {
        state.compressed = true
        state.historyVersion += 1
        emitStats(state, {
          usedTokens: estimateMessageTokens(state.history),
          compressed: true,
          compressing: false,
          reason: 'summary-ready',
        })
        return
      }
    }

    const report = compressContextExtractively(state.history, {
      thresholdTokens: thresholdTokens(),
      contextLimitTokens: runtime.contextTokens,
    })
    if (report) {
      state.compressed = true
      state.historyVersion += 1
      emitStats(state, {
        usedTokens: estimateMessageTokens(state.history),
        compressed: true,
        compressing: false,
        reason: 'fallback',
      })
    } else {
      emitStats(state, { compressing: false })
    }
  }

  /**
   * Record a title the model chose, and tell both the live sidebar and the
   * metadata cache.
   *
   * A run passes a callback bound to ITS conversation; the runtime-level
   * callback below is only a fallback for callers that do not.
   */
  function setSessionTitle(state: SessionState, title: string): void {
    state.manualTitle = title
    // Live update first: the sidebar should not wait for the SQLite write.
    emit({ type: 'session_updated', title }, state.id)
    void import('../local/meta-db.js')
      .then(({ patchMetaSession }) => patchMetaSession(cfg.configDir, state.id, { title }))
      .catch(() => {
        /* meta cache is best-effort; the JSONL write still carries the title */
      })
  }

  const runtime: RuntimeConfig = {
    llm: resolveLlm(cfg, () => effort),
    contextTokens: cfg.llm.contextTokens,
    autoCompact: cfg.llm.autoCompact ?? true,
    compactThreshold: cfg.llm.compactThreshold ?? 0.85,
    compactionMode: !cfg.stub && Boolean(cfg.llm.apiKey) ? 'summary' : 'extractive',
    hardLimitThreshold: 0.9,
    contextCompressed: false,
    onSessionTitle: (title) => {
      const state = activeState()
      if (state) setSessionTitle(state, title)
    },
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
    // A gallery is a GUI surface. The terminal has none, and the `present`
    // plugin already refuses to declare itself there — but the sink is only
    // installed for a desktop host so the composition's capabilities match
    // what the client can actually draw.
    ...(opts.mode === 'desktop' ? { present: askPresent } : {}),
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

  /** A throwaway state, so the header can be answered before any conversation exists. */
  const EMPTY_STATE = createSessionState('')

  /**
   * The provider a single run uses.
   *
   * Returns `undefined` when the run asked for nothing, in which case the
   * composition's live runtime provider is correct (and re-reading it is what
   * makes `/config` changes land without a rebuild). When the run DOES choose a
   * model, a private config copy is resolved so two concurrent runs on different
   * models cannot see each other's choice.
   */
  function llmForRun(
    state: SessionState,
    opts: RunOptions,
  ): { provider: LlmProvider; model: string; effort: Reasoning } | undefined {
    const rowId = opts.provider ?? opts.modelId
    const wantedModel = opts.model ?? (opts.modelId && !rowId ? opts.modelId : undefined)
    const effortOverride = opts.reasoningEffort ?? state.reasoning
    if (!wantedModel && !opts.provider && !opts.modelId && effortOverride === null) return undefined

    const llm = { ...cfg.llm }
    if (wantedModel) llm.model = wantedModel
    if (rowId) {
      const row = readProviders(readLlmFileBlock(cfg.configDir)).providers.find(
        (p) => p.id === rowId,
      )
      if (row) {
        if (row.model) llm.model = row.model
        if (row.baseUrl) llm.baseUrl = row.baseUrl
        llm.wireFormat = row.wireFormat
        if (row.apiKey) llm.apiKey = row.apiKey
      } else if (!wantedModel) {
        // A `modelId` that names no catalogue row is the model name itself. The
        // web agent's ids ARE hub entries, but a caller may reasonably send the
        // literal model; silently dropping it would run the wrong one.
        llm.model = rowId
      }
    }
    const scopedEffort = effortOverride ?? effort
    return {
      provider: resolveLlm({ ...cfg, llm }, () => scopedEffort),
      // What the header should SAY. Read from the resolved copy, not from
      // `cfg.llm`: a catalogue row may carry a different model than the caller's
      // id, and reporting the config's default would name the wrong one.
      model: llm.model,
      effort: scopedEffort,
    }
  }

  /**
   * Gallery requests waiting on a human, and the files they may show.
   *
   * Keyed `<hitlId>/<itemId>` and alive only while the request is: a `path`
   * argument becomes previewable because the model presented it, not because
   * the host has become a file server. Paths are fenced exactly like the fs
   * tools, and a remote workspace (unreadable from this process) simply gets
   * no preview.
   */
  const presentAssets = new Map<string, { path: string; mime: string }>()

  /** The gallery's answer → the tool result the model reads (web's `formatPresentToolResult`). */
  function presentAnswer(answer: string, request: PresentRequestWire): Record<string, unknown> {
    let raw: Record<string, unknown> | null = null
    try {
      const parsed = JSON.parse(answer) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        raw = parsed as Record<string, unknown>
      }
    } catch {
      /* a plain sentence is still an answer: it becomes the comment */
    }
    const selected = Array.isArray(raw?.selected)
      ? raw.selected.filter((x): x is string => typeof x === 'string')
      : []
    const comment =
      typeof raw?.comment === 'string' && raw.comment.trim()
        ? raw.comment.trim()
        : !raw && answer.trim()
          ? answer.trim()
          : undefined
    const action =
      typeof raw?.action === 'string' ? raw.action : selected.length > 0 ? 'select' : 'ack'
    const chosen = selected
      .map((id) => request.items.find((item, index) => (item.id ?? `i${index + 1}`) === id))
      .filter((item): item is PresentRequestWire['items'][number] => Boolean(item))
      .map((item) => item.title ?? item.filename ?? item.id ?? '')
      .filter((title) => title !== '')
    return {
      action,
      selected,
      items: request.items.map((item, index) => ({
        id: item.id ?? `i${index + 1}`,
        kind: item.kind,
        ...(item.title ? { title: item.title } : {}),
        ...(item.filename ? { filename: item.filename } : {}),
      })),
      ...(chosen.length > 0 ? { titles: chosen } : {}),
      ...(comment ? { comment } : {}),
    }
  }

  /**
   * Ask the gallery surface (the desktop shell) for a choice and park the run.
   *
   * Declared as a hoisted function so `createComposition` can be handed the sink
   * while the `api` object that also exposes it is still being built. The
   * request is answered through `respond()` — the same path as `ask_human` — so
   * a gallery reply and a text reply cannot diverge in checkpoint handling.
   */
  async function askPresent(
    request: PresentRequestWire,
    signal: AbortSignal,
    sessionId?: string,
  ): Promise<unknown> {
    // Strict: an unknown sessionId is a caller bug, not a reason to park the
    // question on some other conversation that happens to be active.
    const state = sessionId ? states.get(sessionId) : activeState()
    if (!state) throw new Error('present: no conversation to ask')
    // Auto ids the gallery and the answer both need: `i1, i2, …` unless the
    // model named the card.
    const items = request.items.map((item, index) => ({
      ...item,
      id: item.id?.trim() || `i${index + 1}`,
    }))
    const normalized: PresentRequestWire = { ...request, items }
    const id = `present-${randomUUID()}`
    const assetPrefix = `${id}/`
    for (const item of items) {
      if (!item.id || !item.path) continue
      if (item.kind !== 'image' && item.kind !== 'file') continue
      const fenced = resolvePathAgainstRoots(cfg.workspaceRoot, item.path)
      if (!fenced.ok) continue
      presentAssets.set(`${assetPrefix}${item.id}`, {
        path: fenced.path,
        mime: resolveContentType(undefined, fenced.path),
      })
    }
    return new Promise<unknown>((resolve, reject) => {
      const cleanup = (): void => {
        signal.removeEventListener('abort', onAbort)
        for (const key of [...presentAssets.keys()]) {
          if (key.startsWith(assetPrefix)) presentAssets.delete(key)
        }
      }
      const onAbort = (): void => {
        cleanup()
        reject(new Error('present aborted'))
      }
      if (signal.aborted) {
        cleanup()
        reject(new Error('present aborted'))
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
      const prompt = normalized.prompt ?? '请选择'
      state.pending.set(id, {
        callId: id,
        prompt,
        present: normalized,
        resolve: (answer) => {
          cleanup()
          resolve(presentAnswer(answer, normalized))
        },
        reject: (err) => {
          cleanup()
          reject(err)
        },
      })
      // Parked on a human like ask_human: a resumed run must re-ask the same
      // gallery instead of clicking past a tool call nobody answered.
      if (state.checkpoint) {
        state.checkpoint = {
          requestId: state.checkpoint.requestId,
          status: 'awaiting_hitl',
          hitl: { id, callId: id, prompt, present: normalized },
        }
      }
      emit(
        { type: 'hitl', id, prompt, kind: 'present', present: normalized },
        state.id,
        state.checkpoint?.requestId,
      )
    })
  }

  const api: Feed = {
    moduleApi<T>(id: string): T | undefined {
      // The registry is live: a module adopted after boot (the manager's set) is
      // reachable here without rebuilding anything.
      return kernel.modules.get<T>(id)
    },
    metrics() {
      const state = activeState()
      // The values the kernel will ACTUALLY use (config, not a UI default).
      return {
        model: state?.model ?? cfg.llm.model,
        reasoning: state?.reasoning ?? effort,
        ctxCap: cfg.llm.contextTokens,
        ctxUsed: estimateMessageTokens(state?.history ?? []),
        compactAt: Math.round(runtime.compactThreshold * 100),
      }
    },
    contextStats() {
      const state = activeState() ?? EMPTY_STATE
      return state.lastStats ?? statsSnapshot(state)
    },
    subscribe(cb) {
      subs.add(cb)
      // Late subscribers (and anyone reading only the event stream) still get the
      // real config values; the App already seeded its first frame via `metrics()`.
      // Regression: the chip used to show a hard-coded `reasoning: medium`, which
      // hid the fact that config defaulted to `off`.
      const state = activeState() ?? EMPTY_STATE
      cb({
        type: 'metrics',
        metrics: {
          model: state.model ?? cfg.llm.model,
          reasoning: state.reasoning ?? effort,
          ctxCap: cfg.llm.contextTokens,
          ctxUsed: estimateMessageTokens(state.history),
          compactAt: Math.round(runtime.compactThreshold * 100),
        },
      })
      const stats = statsSnapshot(state)
      state.lastStats = stats
      cb({ type: 'context_stats', sessionId: activeId ?? undefined, ...stats })
      return () => subs.delete(cb)
    },
    run(prompt, runOpts = {}) {
      const state = stateForCall(runOpts.sessionId)
      // One run per conversation. A different conversation may run concurrently —
      // its own controller, queue and history make that safe.
      if (state.controller) return
      const runController = new AbortController()
      state.controller = runController
      const q = new ActionQueue()
      state.queue = q
      // Capture BEFORE the async work: a later selection must not re-label this
      // run's events or save the transcript under a different conversation.
      const runSessionId = state.id
      const runStartedAt = state.startedAt
      const runRequestId = randomUUID()
      // Resolve the provider BEFORE the async work, from a private config copy:
      // another conversation may pick a different model while this one is queued
      // behind a summary, and a process-wide pointer would hand it the wrong one.
      const scoped = llmForRun(state, runOpts)
      const runEffort = scoped?.effort ?? effort
      // From here until the run settles, this conversation has a checkpoint:
      // a host that dies, an interrupt, or a HITL stall all leave a record of
      // where the turn stopped (see `resume`).
      state.checkpoint = { requestId: runRequestId, status: 'running' }
      const runStartedMs = Date.now()
      state.abortReason = undefined
      // Say what this run will use, not what the header guesses: a run can pick a
      // different model from the process default, and a client needs the moment
      // it began to keep its elapsed-time display honest across a reconnect.
      emit(
        {
          type: 'run_started',
          startedAt: new Date(runStartedMs).toISOString(),
          ...(scoped ? { model: scoped.model } : {}),
          effort: runEffort,
          limitTokens: runtime.contextTokens,
          thresholdTokens: thresholdTokens(),
        },
        runSessionId,
        runRequestId,
      )

      /**
       * Report the end of this run exactly once.
       *
       * The body, the rejection path and an early return can all reach the end
       * (an abort may either throw or return before the first model call), so
       * the guard keeps a client from seeing two terminal events for one run.
       */
      let runSettled = false
      const finishRun = (outcome: 'done' | 'interrupted', message?: string): void => {
        if (runSettled) return
        runSettled = true
        if (outcome === 'interrupted') {
          emit(
            {
              type: 'interrupted',
              reason: state.abortReason ?? 'user_interrupt',
            },
            runSessionId,
            runRequestId,
          )
        }
        if (message) emit({ type: 'error', message }, runSessionId, runRequestId)
        emit({ type: 'run_ended', outcome }, runSessionId, runRequestId)
      }

      const runPromise = (async () => {
        // A summary started by the previous run belongs to the history this run
        // is about to send. Wait for it (bounded) before taking the snapshot.
        await consumeSummary(state)
        if (runController.signal.aborted) return
        startSummary(state, prompt)
        emitStats(
          state,
          {
            usedTokens: estimateMessageTokens(state.history) + estimateTokens(prompt),
            compressed: state.compressed,
            compressing: summaryActive(state),
            reason: 'run-start',
          },
          runRequestId,
        )
        // The run's own model is worth stating: the header otherwise shows the
        // session default while this run talks to something else.
        if (scoped && (runOpts.model || runOpts.modelId || runOpts.provider)) {
          emit(
            {
              type: 'metrics',
              metrics: {
                model: scoped.model,
                reasoning: runEffort,
              },
            },
            runSessionId,
            runRequestId,
          )
        }

        // The session's own array, so this run continues the conversation instead
        // of starting a new one. Read AFTER consumeSummary: a merge may replace it.
        const messages: RunParams['messages'] = state.history
        /**
         * Write one snapshot of this session. `blocks` is the FULL transcript
         * (previous runs + the snapshot's own blocks); progress snapshots arrive
         * while the run streams, before the final `onTurnEnd`.
         */
        const persistRun = (
          snap: TurnSnapshot,
          blocks: StreamBlock[],
          run?: SessionRunInfo,
        ): void => {
          // Bind the whole configuration to the session, not just the kernel's
          // half: the header line carries model / reasoning effort / chip order
          // / panes so reopening a conversation can restore how it was set up.
          let config: SessionConfig | undefined
          try {
            config = sessionConfig?.()
          } catch {
            /* a failing provider must never lose the transcript */
          }
          // Where this run stands, so a later `resume` can tell a finished turn
          // from one that stopped. The checkpoint is the live truth (respond()
          // and cancel() update it); the fallback covers the moment after it was
          // cleared.
          const runInfo: SessionRunInfo =
            run ??
            (state.checkpoint?.requestId === runRequestId
              ? {
                  status: state.checkpoint.status,
                  ...(state.checkpoint.hitl ? { hitl: state.checkpoint.hitl } : {}),
                }
              : { status: runController.signal.aborted ? 'interrupted' : 'done' })
          // Through the CONNECTOR, so turning the session module off stops the
          // log rather than leaving this call site running. The result is not
          // reported to the transcript: the user turned it off deliberately, and
          // a note per turn would be noise about a decision they made.
          kernel.connectors.session.save({
            meta: {
              id: runSessionId,
              title: state.manualTitle ?? titleFrom(snap.title),
              createdAt: runStartedAt,
              updatedAt: Date.now(),
              workspaceRoot: cfg.workspaceRoot,
              run: runInfo,
              ...(config ? { config } : {}),
            },
            messages: snap.messages,
            blocks,
          })
        }
        // Resolved here rather than in the host: a run started from the TUI UI
        // and one from the desktop must see the same attachments, and a vanished
        // id is dropped instead of failing the turn.
        const attachments = await resolveAttachments(cfg.configDir, runOpts.attachmentIds)
        if (runController.signal.aborted) return
        const params: Omit<RunParams, 'workspaceRoot' | 'systemPrompt' | 'tools'> = {
          prompt,
          ...(attachments.length > 0 ? { attachments } : {}),
          ...(runOpts.suppressUserTurn ? { suppressUserTurn: true } : {}),
          sessionId: runSessionId,
          signal: runController.signal,
          messages,
          actionQueue: q,
          // Per-run: a background summary, the model choice and the title sink all
          // belong to THIS conversation, not to whatever the UI is showing.
          runtime: {
            ...(scoped ? { llm: scoped.provider } : {}),
            contextSummary: summaryPortFor(state),
            contextCompressed: state.compressed,
            onSessionTitle: (title) => setSessionTitle(state, title),
          },
          onHtl: (id: string, prompt: string) =>
            new Promise<string>((resolve, reject) => {
              const callId = id.startsWith('hitl-') ? id.slice('hitl-'.length) : id
              state.pending.set(id, { resolve, reject, callId, prompt })
              // Parked on a human: record which question, so a resumed run can
              // re-ask it instead of continuing past a tool call nobody approved.
              if (state.checkpoint?.requestId === runRequestId) {
                state.checkpoint = {
                  requestId: runRequestId,
                  status: 'awaiting_hitl',
                  hitl: { id, callId, prompt },
                }
              }
            }),
          /**
           * Checkpoints keep the session resumable (and make a first turn appear
           * on disk at all) if the host is killed or WAW is restarted mid-run.
           */
          onProgress: (snap: TurnSnapshot) => persistRun(snap, [...state.blocks, ...snap.blocks]),
          onTurnEnd: (snap: TurnSnapshot) => {
            // The runner only knows the current run's blocks. Append them to THIS
            // session's transcript, even if the UI moved on to another session.
            state.blocks = [...state.blocks, ...snap.blocks]
            persistRun(snap, state.blocks)
          },
        }
        for await (const e of kernel.run(params)) {
          emit(e, runSessionId, runRequestId)
          // The kernel's closing block is where a run's own timing appears.
          // Reported as `run_timing` so a client that reconnects mid-run can
          // draw the finished duration instead of guessing from arrival times.
          if (e.type === 'block' && e.block.kind === 'close' && e.block.stats) {
            emit(
              {
                type: 'run_timing',
                elapsedMs: Date.now() - runStartedMs,
                endedAt: new Date().toISOString(),
              },
              runSessionId,
              runRequestId,
            )
          }
        }
        // A run that reached its final turn is complete: there is nothing left
        // to resume, and a stale checkpoint would let `resume` re-answer it.
        if (state.checkpoint?.requestId === runRequestId) state.checkpoint = null
        // The per-turn save happened while the run was still "running"; this one
        // records the fact that it finished, which is how a later `resume` tells
        // a completed conversation from one that was killed mid-answer.
        persistRun({ messages: state.history, blocks: state.blocks, title: prompt }, state.blocks, {
          status: 'done',
        })
        emitStats(state, { compressing: summaryActive(state), reason: 'run' }, runRequestId)
        finishRun(runController.signal.aborted ? 'interrupted' : 'done')
      })()
        .catch((err) => {
          const aborted = runController.signal.aborted
          if (state.checkpoint?.requestId === runRequestId) {
            // Aborted means the user (or a session switch) stopped it and it can
            // be continued; anything else is a failure to retry, not resume.
            state.checkpoint = aborted ? { ...state.checkpoint, status: 'interrupted' } : null
          }
          // An aborted run is not an error: the web agent reports `interrupted`,
          // and a client that painted "run failed" over a user's own cancel
          // would be lying about what happened.
          emit({ type: 'state', state: aborted ? 'done' : 'err' }, runSessionId, runRequestId)
          // Web's `run_ended.outcome` is only done/interrupted: a failure is
          // reported by the `error` event above, and the run still "ended".
          finishRun(aborted ? 'interrupted' : 'done', aborted ? undefined : errorText(err))
        })
        .finally(() => {
          // An abort before the first model call returns early instead of
          // throwing; without this the client would see a run that never ends.
          if (!runSettled) finishRun(runController.signal.aborted ? 'interrupted' : 'done')
          if (state.queue === q) {
            q.clear()
            state.queue = null
          }
          if (state.controller === runController) state.controller = null
          if (state.done === runPromise) state.done = null
        })
      state.done = runPromise
    },
    queue(text, sessionId) {
      const state = sessionId ? states.get(sessionId) : activeState()
      if (!state?.queue) return
      // The web agent answers a queued interjection with `queued` + its seq, so
      // the client can tell "accepted into the turn" from "lost on the way".
      const seq = state.queue.push(text)
      emit({ type: 'queued', seq, text }, state.id, state.checkpoint?.requestId)
    },
    respond(id, answer, sessionId) {
      const state =
        (sessionId ? states.get(sessionId) : undefined) ??
        activeState() ??
        [...states.values()].find((s) => s.pending.has(id))
      if (!state) return
      const p = state.pending.get(id)
      if (p) {
        p.resolve(answer)
        state.pending.delete(id)
        // The question is answered, so the checkpoint describes a run that is
        // working again — resuming now would re-ask what was just answered.
        if (state.checkpoint?.hitl?.id === id) {
          state.checkpoint = { requestId: state.checkpoint.requestId, status: 'running' }
        }
        // Everyone watching this conversation should close the same dialog, not
        // only the client that answered (web agent's `hitl_resolved`).
        emit({ type: 'hitl_resolved', id, callId: p.callId }, state.id)
        return
      }
      // No live waiter: the run that asked is gone (cancelled, or this host was
      // restarted). The answer is still valid — feed it back as the tool result
      // and continue, exactly like the web agent's offline hitl_response path.
      const checkpoint = state.checkpoint
      if (
        checkpoint?.status !== 'awaiting_hitl' ||
        !checkpoint.hitl ||
        (checkpoint.hitl.id !== id && checkpoint.hitl.callId !== id)
      ) {
        return
      }
      const { callId } = checkpoint.hitl
      state.checkpoint = null
      state.history.push({ role: 'tool', tool_call_id: callId, content: answer })
      emit({ type: 'hitl_resolved', id, callId }, state.id)
      void api.run(CONTINUE_HINT, { sessionId: state.id })
    },
    askPresent,
    presentAsset(id, itemId) {
      return presentAssets.get(`${id}/${itemId}`) ?? null
    },
    setReasoning(next, sessionId) {
      const state = sessionId ? states.get(sessionId) : activeState()
      if (!state) {
        if (next === effort) return
        effort = next
        // Session-only: the switch changes what the kernel requests from the next
        // turn on, and is deliberately NOT written back to config.json.
        emit({ type: 'block', block: { kind: 'meta', text: `reasoning → ${next}` } })
        emit({ type: 'metrics', metrics: { reasoning: next } })
        return
      }
      if ((state.reasoning ?? effort) === next) return
      state.reasoning = next
      emit({ type: 'block', block: { kind: 'meta', text: `reasoning → ${next}` } }, state.id)
      emit({ type: 'metrics', metrics: { reasoning: next } }, state.id)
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
        for (const state of states.values()) abortSummary(state)
      }
      const touchesCatalogue =
        Boolean(patch.provider) ||
        Boolean(patch.model) ||
        Boolean(patch.baseUrl) ||
        patch.apiKey !== undefined ||
        Boolean(patch.wireFormat) ||
        Boolean(patch.persist)
      let resolved: Extract<ReturnType<typeof resolvePersistTarget>, { ok: true }> | null = null
      if (touchesCatalogue) {
        const list = readProviders(readLlmFileBlock(cfg.configDir))
        const next = resolvePersistTarget(list, patch)
        if (!next.ok) return next
        resolved = next
        const target = next.target
        cfg.llm.model = target.model ?? cfg.llm.model
        if (target.baseUrl) cfg.llm.baseUrl = target.baseUrl
        cfg.llm.wireFormat = target.wireFormat
        // Key comes from the row we landed on. A switch must not keep the previous
        // row's key; an omitted apiKey on the same row leaves that row's key.
        if (patch.apiKey !== undefined) cfg.llm.apiKey = patch.apiKey
        else if (next.switched) cfg.llm.apiKey = target.apiKey
        else if (target.apiKey) cfg.llm.apiKey = target.apiKey
        if (patch.model) notes.push(`model (${patch.model})`)
        if (next.switched || patch.provider) notes.push('provider (' + target.id + ')')
        if (patch.baseUrl) notes.push('baseUrl')
        if (patch.apiKey !== undefined) notes.push('apiKey')
        if (patch.wireFormat) notes.push('wireFormat')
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
        if (!resolved) return { ok: false, reason: 'no provider' }
        const target = resolved.target
        const llmPatch: Record<string, unknown> = {
          ...writeProviders(resolved.list),
          model: cfg.llm.model,
          ...(target.baseUrl ? { baseUrl: target.baseUrl } : {}),
          wireFormat: target.wireFormat,
          contextTokens: cfg.llm.contextTokens,
          autoCompact: cfg.llm.autoCompact,
          compactThreshold: cfg.llm.compactThreshold,
        }
        if (patch.apiKey !== undefined) llmPatch.apiKey = patch.apiKey
        else if (target.apiKey) llmPatch.apiKey = target.apiKey
        else if (resolved.switched) llmPatch.apiKey = ''
        const saved = saveConfig(cfg.configDir, { llm: llmPatch })
        if (!saved.ok) return { ok: false, reason: saved.reason }
      }
      emit({
        type: 'metrics',
        metrics: { model: cfg.llm.model, ctxCap: cfg.llm.contextTokens },
      })
      emitStats(activeState() ?? EMPTY_STATE, { reason: 'run' })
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
        wireFormat: cfg.llm.wireFormat,
        providers: list.providers.map((p) => ({
          id: p.id,
          ...(p.label ? { label: p.label } : {}),
          ...(p.model ? { model: p.model } : {}),
          baseUrl: p.baseUrl,
          wireFormat: p.wireFormat,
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
        const state = stateFor(states, file.meta.id, file.meta.createdAt)
        abortSummary(state)
        stopRun(state)
        // The stored conversation replaces whatever this process held. Its header
        // says where the last run stopped, so `resume` can continue a turn that
        // ended with the host (a completed one records `done` and is not resumed).
        const storedRun = file.meta.run
        state.checkpoint =
          storedRun && resumableStatus(storedRun.status)
            ? {
                requestId: '',
                status: storedRun.status,
                ...(storedRun.hitl ? { hitl: storedRun.hitl } : {}),
              }
            : null
        activeId = state.id
        state.startedAt = file.meta.createdAt
        // A stored title may be the model's own naming; keep it across resumes.
        state.manualTitle = file.meta.title || null
        state.history = file.messages
        // Repair sessions written before the transcript was accumulated: those
        // files kept every message but only the last run's blocks.
        state.blocks = repairedTranscript(file.messages, file.blocks)
        state.historyVersion += 1
        state.compressed = file.messages.some(isSummaryMessage)
        const stats = emitStats(state, {
          compressed: state.compressed,
          compressing: false,
          reason: 'resume',
        })
        return { blocks: state.blocks, title: file.meta.title, contextStats: stats }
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
        // Every conversation's in-flight summary was built against the old
        // settings; none of them may land after this change.
        for (const state of states.values()) abortSummary(state)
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

      emitStats(activeState() ?? EMPTY_STATE, { reason: 'run' })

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
      return activeId
    },
    hasSession(sessionId) {
      return states.has(sessionId)
    },
    newSession() {
      // Forget the conversation as well as the transcript, or the next run would
      // quietly keep talking to the old one through the history array.
      // Allocate id now so HTTP clients (desktop) can keep sidebar id in sync —
      // otherwise the next /run invents a different id and resume forever 404s.
      // Only the conversation being left is stopped: another session's run is
      // still that session's business.
      const previous = activeState()
      if (previous) {
        abortSummary(previous)
        stopRun(previous)
      }
      const state = createSessionState()
      states.set(state.id, state)
      activeId = state.id
      emitStats(state, {
        usedTokens: 0,
        compressed: false,
        compressing: false,
        reason: 'run-start',
      })
      return state.id
    },
    compact(sessionId) {
      const state = sessionId ? states.get(sessionId) : activeState()
      // A run in flight owns the array; manual compaction must wait for it.
      if (!state || state.controller || !compactionEnabled()) return null
      // A pending summary was built against the pre-compact history; the manual
      // splice would make it stale. Drop it before mutating.
      abortSummary(state)
      const report = kernel.connectors.compaction.extract
        ? kernel.connectors.compaction.extract(state.history, cfg.llm.contextTokens, 0)
        : compressContextExtractively(state.history, {
            // trigger=0: manual /compact always runs down to the target.
            thresholdTokens: 0,
            contextLimitTokens: cfg.llm.contextTokens,
          })
      if (report) {
        state.compressed = true
        state.historyVersion += 1
        emitStats(state, {
          usedTokens: estimateMessageTokens(state.history),
          compressed: true,
          compressing: false,
          reason: 'manual',
        })
      }
      return report
    },
    async compactOutcome(sessionId) {
      const state = sessionId ? states.get(sessionId) : activeState()
      if (!state) {
        return { ok: false, reason: 'nothing', note: '当前没有会话，/compact 未执行' }
      }
      if (state.controller) {
        return { ok: false, reason: 'busy', note: '当前有对话在进行，请稍后再试' }
      }
      if (!compactionEnabled()) {
        return { ok: false, reason: 'disabled', note: '压缩模块已禁用，/compact 未执行' }
      }
      abortSummary(state)
      const report = kernel.connectors.compaction.extract
        ? kernel.connectors.compaction.extract(state.history, cfg.llm.contextTokens, 0)
        : compressContextExtractively(state.history, {
            thresholdTokens: 0,
            contextLimitTokens: cfg.llm.contextTokens,
          })
      if (report) {
        state.compressed = true
        state.historyVersion += 1
        emitStats(state, {
          usedTokens: estimateMessageTokens(state.history),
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
    async resume(sessionId) {
      const id = sessionId ?? activeId ?? undefined
      let state = id ? states.get(id) : activeState()
      if (!state && id) {
        // Never opened in this process: read the stored conversation back so the
        // continued run has its history, not just an empty shell.
        await api.session?.(id)
        state = states.get(id)
      }
      if (!state) return 'nothing'
      // Already working: resuming is a no-op rather than a second run.
      if (state.controller) return 'nothing'

      const cp = state.checkpoint
      if (cp?.status === 'awaiting_hitl' && cp.hitl) {
        // Re-ask. The answer comes back through respond(), which appends the tool
        // result and continues — the same two-step the web agent uses when the
        // client reconnects while a question is outstanding.
        emit(
          {
            type: 'hitl',
            id: cp.hitl.id,
            prompt: cp.hitl.prompt,
            // A parked gallery must come back as a gallery: a plain prompt
            // would ask a text question the model never wrote.
            ...(cp.hitl.present ? { kind: 'present' as const, present: cp.hitl.present } : {}),
          },
          state.id,
          cp.requestId,
        )
        return 'awaiting_hitl'
      }
      if (cp?.status === 'interrupted' || cp?.status === 'running') {
        // `running` is what the header says when the host died mid-answer: the
        // turn is simply not finished yet.
        api.run(CONTINUE_HINT, { sessionId: state.id })
        return 'started'
      }
      return 'nothing'
    },
    async regenerate(sessionId, runOpts = {}) {
      const id = sessionId ?? activeId ?? undefined
      if (!id) return 'nothing'
      let state = states.get(id)
      if (!state) {
        await api.session?.(id)
        state = states.get(id)
      }
      if (!state) return 'nothing'
      // Stop the run in flight and let it settle BEFORE rewriting the history:
      // its finally block appends the aborted turn, and it would otherwise land
      // on top of the trimmed one.
      if (state.controller) {
        // Label the abort before cancel() runs: the settling catch reads this to
        // report `interrupted{reason}` truthfully.
        state.abortReason = 'regenerate'
        api.cancel(id)
        const settled = state.done
        if (settled) {
          await Promise.race([settled, new Promise<void>((r) => setTimeout(r, 2_000))])
        }
      }
      const trimmed = trimToLastUserTurn(state.history)
      if (!trimmed) return 'nothing'
      const last = trimmed[trimmed.length - 1]
      const prompt = last ? userText(last) : ''
      state.history = trimmed
      // Keep the user's turn on screen; everything after it is about to be
      // produced again.
      state.blocks = trimBlocksToLastUserTurn(state.blocks)
      state.historyVersion += 1
      state.checkpoint = null
      // `suppressUserTurn`: the history already ends with this user message.
      api.run(prompt, { ...runOpts, sessionId: id, suppressUserTurn: true })
      return 'started'
    },
    cancel(sessionId) {
      const state = sessionId ? states.get(sessionId) : activeState()
      if (!state) return
      // A cancel is the user's interrupt unless the caller already said why
      // (regenerate, shutdown). Never overwrite a truthful reason.
      state.abortReason ??= 'user_interrupt'
      // Remember the question the run was parked on: cancelling must not throw
      // away the ability to answer it later (web agent keeps it in the
      // `awaiting_hitl` checkpoint and re-asks on resume).
      const [hitlId, waiter] = [...state.pending.entries()][0] ?? []
      if (state.checkpoint && state.checkpoint.status !== 'interrupted') {
        state.checkpoint = {
          ...state.checkpoint,
          status: 'interrupted',
          ...(state.checkpoint.hitl || !hitlId || !waiter
            ? {}
            : {
                hitl: {
                  id: hitlId,
                  callId: waiter.callId,
                  prompt: waiter.prompt,
                  ...(waiter.present ? { present: waiter.present } : {}),
                },
              }),
        }
      }
      // Reject any pending HITL so the kernel's awaits unwedge instead of hanging.
      for (const { reject } of state.pending.values()) reject(new Error('aborted'))
      state.pending.clear()
      state.controller?.abort() // do NOT clear subs — a later run() reuses them
      // Release the run slot now, not in the aborted run's finally: a user who
      // cancels and immediately sends again must not be silently ignored. The
      // finally block checks controller identity before clearing.
      state.controller = null
      state.queue?.clear()
      state.queue = null
    },
    dispose() {
      // Cancel first: a run in flight would otherwise be left holding a tool call
      // into a server we are about to kill.
      for (const state of states.values()) {
        abortSummary(state)
        for (const { reject } of state.pending.values()) reject(new Error('aborted'))
        state.pending.clear()
        // Shutdown, not a user's decision: label it so a run settling during
        // teardown reports `disconnect` rather than a bogus interrupt.
        state.abortReason ??= 'disconnect'
        state.controller?.abort()
      }
      subs.clear()
      // Unload the bundled mechanisms before the hub: a timer that fires while
      // the process is going down would start a run against a kernel whose tool
      // servers are being killed. `dispose` is synchronous and idempotent.
      kernel.bundled.dispose()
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
    pluginServices() {
      return {
        prompt: {
          section: (id, text) => {
            if (text === null) kernel.pluginPromptSections.delete(id)
            else kernel.pluginPromptSections.set(id, text)
            return { ok: true }
          },
          // The plugin's view of the shared map: what will reach the next prompt.
          sections: () => Object.fromEntries(kernel.pluginPromptSections),
        },
        llm: () => ({
          model: cfg.llm.model,
          // `cfg.llm` carries the WIRE (how to talk), not a catalogue row id —
          // the provider name lives in the row that produced this config, and a
          // plugin that needs it can match on model + wire.
          wireFormat: cfg.llm.wireFormat,
        }),
        session: () => {
          // What the UI is looking at, since that is what a panel is about. A
          // plugin that needs another conversation asks the host for it by id.
          const state = activeState()
          return {
            ...(state ? { sessionId: state.id } : {}),
            ...(state?.manualTitle ? { title: state.manualTitle } : {}),
            messages: state?.history.length ?? 0,
          }
        },
      }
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
        // The switch is process-wide, so every conversation's view of it changes.
        for (const state of states.values()) {
          if (!on) abortSummary(state)
          emitStats(state, {
            enabled: on,
            compressing: on ? summaryActive(state) : false,
            reason: on ? 'run' : 'disabled',
          })
        }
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
      /**
       * Tell connected surfaces the plugin roster moved.
       *
       * The change is pushed as an EVENT (web's `plugins_updated`) instead of
       * making every client poll the registry: a plugin switched off in one
       * window must disappear from the others without a reload.
       */
      const announce = (): void => {
        emit({ type: 'plugins_updated', ts: Date.now(), reason: op }, activeId)
      }
      try {
        if (op === 'toggle') {
          // The direction is resolved HERE, next to the state it reads: the
          // reducer records the intent to toggle, not the value it should become,
          // so two keys pressed on one row can never both mean "off".
          hub.setEnabled(id, !hub.status().find((s) => s.id === id)!.enabled)
          announce()
          return { ok: true }
        }
        if (op === 'remove') {
          const removed = hub.removeServer(id)
          if (removed.ok) announce()
          return removed
        }
        const reloaded = await hub.reload(id)
        if (reloaded.ok) announce()
        return reloaded
      } catch (err) {
        // `reload` throws for an unknown id and the transport can throw on a
        // refused spawn. Either way the user asked for something and it did not
        // happen, so it comes back as a refusal rather than as a crash.
        return { ok: false, reason: err instanceof Error ? err.message : String(err) }
      }
    },
  }

  // A bundled mechanism's wake-up becomes a message in the session it named,
  // through the SAME run slot as a user message: while that conversation has a
  // run, the task joins its ActionQueue (answered within the turn); otherwise it
  // starts a run in that conversation. A job whose session is not loaded is
  // skipped and says so — running it against an empty history would overwrite
  // the stored session with a transcript that never had its messages.
  //
  // Installed as a PORT rather than read from the composition because the run
  // slot is this file's, not the kernel's: a mechanism that reached into `states`
  // would be exactly the coupling the plugin boundary exists to prevent.
  kernel.bundled.setWake((task, opts) => {
    const state = opts?.sessionId ? states.get(opts.sessionId) : stateForCall()
    if (!state) return { ok: false, reason: 'session is not loaded; wake-up skipped' }
    if (state.controller) {
      state.queue?.push(task)
      return { ok: true }
    }
    api.run(task, { sessionId: state.id })
    return { ok: true }
  })

  // A bundled mechanism's own state change (goal/plan/pursuit) becomes a
  // web-shaped event on the conversation it names. The mechanism never sees the
  // run slot, so the feed attaches the conversation and the run open on it —
  // the same tagging every other event gets.
  kernel.bundled.setEmit((event, sessionId) => {
    const sid = sessionId ?? activeId
    emit(event, sid, sid ? states.get(sid)?.checkpoint?.requestId : undefined)
  })
  return api
}

// `toServerRow` lives in `plugin/server-row.ts`: the bundled-plugin runner reads
// the same hub status, and two copies would be two answers to one question.
