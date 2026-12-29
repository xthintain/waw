import type { TuiCompactionSummary } from '@waw/shared-types'
import type { CompactReport } from '../agent/context.js'
import type { HitlOption, ParallelRunContext } from '../agent/types.js'
import type { ParallelTask } from './parallel/types.js'
import type { PresentRequestWire } from '../plugin/present-contract.js'
import type { SessionFile, SessionMeta } from '../local/history.js'
import type { AgentEvent, ContextStats } from './events.js'

import { type Reasoning, type StreamBlock, type TopMetrics } from '../ui-state/model.js'

import type { SessionConfig } from '../config/session-config.js'

import type { LlmMessage, LlmWireFormat } from '@waw/llm-compat'

import type { ServerRow } from '../plugin/model.js'

import type { ToolEntry } from '../input/toolIndex.js'

import type { ServerDraft } from '../plugin/server-draft.js'

import type { ModuleHandle } from '../plugin/module-handle.js'

import type { PluginServices } from '../plugin/api.js'

import type { ToolHandle } from '../plugin/tool-handle.js'

import type { ModuleRegistry, ModuleStatus } from '../core/registry.js'

import type { ModuleGroupSpec } from '../core/bootstrap.js'

import type { Connectors } from '../core/connectors.js'

import type { ConfigPatch } from '../config/index.js'
import type {
  SkillInstallRequest,
  SkillInstallResult,
  SkillMarketSearchRequest,
  SkillMarketSearchResult,
  SkillResolveRequest,
  SkillResolveResult,
} from '../plugin-hub/skill-book/types.js'

// Feed 的对外契约：运行选项、事件与 Feed 接口。

export type CompactOutcome = {
  ok: boolean
  note: string
  report?: CompactReport
  compaction?: TuiCompactionSummary
  reason?: 'busy' | 'disabled' | 'nothing' | 'pending' | 'error'
  compressing?: boolean
}

/** `newSession`: whether leaving the current conversation also stops its run. */
export type NewSessionOptions = {
  /**
   * Stop the conversation being left (default true). A terminal has one visible
   * conversation and abandoning it means stopping it; a client that keeps many
   * conversations alive at once must not abort someone else's turn.
   */
  stopActive?: boolean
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
   * Present only for a parallel child: appends the child prompt section and
   * advertises `parallel::*`. The coordinator fills it in; a client never does.
   */
  parallel?: ParallelRunContext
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
  /**
   * The endpoint this run talks to.
   *
   * A model alone is not enough to be self-describing: the process-wide pointer
   * may have been moved by another client between this caller's `/llm` push and
   * its run, and `modelId` would then be sent to that client's endpoint. A
   * client that knows its provider sends all three, so the run cannot be
   * retargeted.
   */
  baseUrl?: string
  apiKey?: string
  wireFormat?: LlmWireFormat
  reasoningEffort?: Reasoning
  /** 这次请求要用哪个推理方言（模型上显式配的）；省略则沿用进程 cfg。 */
  reasoningDialect?: string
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
  /**
   * Run without a human in the loop: every gated tool call is approved and
   * `ask_human` answers itself.
   *
   * Host-internal only (the engineering-tree repair run). The HTTP `/run`
   * route deliberately does not forward it, so it cannot be a client switch.
   */
  autoApproveTools?: boolean
  /**
   * What the transcript shows for this turn, when the prompt is a program
   * expansion the user never typed.
   *
   * A slash command sends a long instruction the model needs; the reader who
   * typed `/init` must not be handed that instruction back as their own message.
   * The model still receives `prompt` — this only names the turn.
   */
  displayPrompt?: string
}

/** What `feed.resume()` did — a stopped turn continued, a question re-asked, or nothing to do. */
export type ResumeOutcome = 'started' | 'awaiting_hitl' | 'nothing'

/** What `feed.wakeAfterRestart()` did. */
export type RestartWakeOutcome = 'started' | 'nothing'

/**
 * The result of a host restart, handed back to the conversation that asked.
 *
 * The model's tool call does not survive the process, so this is delivered by
 * the REPLACEMENT host: it becomes the `role:tool` result of the call that was
 * in flight, and the run continues from there.
 */
export interface RestartWakeInput {
  sessionId: string
  /** What the model reads as the tool result. */
  result: string
  /** From the old host's request to this process listening. */
  elapsedMs: number
  /** The new host's instance id. */
  instance: string
}

/** What `feed.regenerate()` did — a fresh run started, or there was no user turn. */
export type RegenerateOutcome = 'started' | 'nothing'

/** Options for `feed.editAndResend()` — target user turn offset from the end plus replacement text. */
export type EditResendOptions = RunOptions & {
  prompt: string
  userTurnFromEnd: number
}

/**
 * A conversation's unfinished turn, as a late-joining client must see it.
 *
 * `live` is the only field that answers "is the host working right now": a run
 * parked on a question is live (the run loop is waiting on the answer), while a
 * stored `running` header on a process that was restarted is not — the web
 * agent draws the same line between its run row and a dead run.
 */
export type SessionRunView = {
  /** The run loop is executing (or parked on `hitl`) in this host process. */
  live: boolean
  status: 'running' | 'awaiting_hitl' | 'interrupted'
  /** The run's own id, for `hitl_response`/interrupt routing. */
  requestId?: string
  /** A question that is still open; the client must re-ask it. */
  hitl?: {
    id: string
    callId: string
    prompt: string
    kind?: 'shell_approval' | 'tool_approval' | 'ask_human' | 'present'
    shell?: { command: string; matchedRule: string }
    options?: HitlOption[]
    present?: PresentRequestWire
  }
}

/**
 * One shipped skill book, as the settings page lists it.
 *
 * Only the BUILTIN books are listed: a user-installed book of the same id has no
 * `.builtin.json`, so it is never editable here and never gets an override.
 */
export interface BuiltinSkillRow {
  id: string
  /** Effective name — the edit's frontmatter when it has one. */
  name: string
  /** Effective description, which is what the prompt index advertises. */
  description?: string
  /** The shipped description, shown as "default" next to an edit. */
  descriptionDefault?: string
  /** An override exists at `<book>/.edited/SKILL.md`. */
  edited: boolean
  /** The user parked it in /plugins; it stays listed and editable. */
  enabled: boolean
  files: string[]
  bytes: number
  /** The edit has no usable description, so the shipped one is still advertised. */
  metaWarning: boolean
  /** The shipped book changed since the edit was saved (a program upgrade). */
  baseChanged: boolean
}

/** The full document, for the editor. Both halves are untruncated. */
export interface BuiltinSkillDetail extends BuiltinSkillRow {
  /** What `skill::read` returns now: the edit when present, else the shipped text. */
  text: string
  /** The shipped `SKILL.md`, for "恢复默认" and for "saved an exact copy" checks. */
  baseText: string
  mtimeMs: number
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
   *
   * `attachmentIds` are the host's stored ids for the files sent with it. They
   * are resolved here rather than by the caller: only the host knows the
   * attachment store, and an id that no longer resolves is dropped instead of
   * failing the interjection.
   */
  queue(text: string, sessionId?: string, attachmentIds?: string[]): void
  /**
   * Reply to a pending HITL question. `sessionId` disambiguates when two
   * conversations ask at once; omitted means "whichever one owns this id".
   */
  /**
   * Answer a question. Returns whether the answer was ACCEPTED.
   *
   * `false` means no conversation holds this question (already answered, or the
   * run that asked is gone and its checkpoint was not kept). A client that
   * treats a refusal as success closes its dialog while the run stays parked.
   */
  respond(id: string, answer: string, sessionId?: string): boolean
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
    /** 模型上显式配的推理方言（`auto` = 按 wire + host 推断）。 */
    reasoningDialect?: string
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
   * The whole conversation body, for a caller that STORES it (the desktop
   * timeline keeps one inside each snapshot).
   *
   * `running: true` means the transcript is still being written — a copy taken
   * then would freeze half a turn — so the caller refuses instead of saving it.
   * `title`/`createdAt`/`workspaceRoot` ride along because the caller has to
   * rebuild a header for the copy; without them a restored conversation would
   * lose its name and surface under the wrong project.
   */
  sessionSnapshot?(id: string): Promise<{
    running: boolean
    title: string
    createdAt: number
    workspaceRoot: string
    messages: LlmMessage[]
    blocks: StreamBlock[]
  } | null>
  /**
   * Overwrite a session file through the feed's serialised save chain.
   *
   * A caller that writes the JSONL itself (restore) races the saves already
   * queued for that conversation, and a late one would put the old transcript
   * back. Sharing the chain orders the two, and the meta cache is refreshed
   * exactly as a normal save does.
   */
  writeSessionFile?(file: SessionFile): Promise<void>
  /**
   * What a conversation's run looks like to a client that just joined.
   *
   * The event stream only reports CHANGES, so a client that (re)connects — a
   * page reload, a webview restart — would otherwise learn nothing about a run
   * already in flight or parked on a question, and its transcript would keep
   * claiming "Running" with no way to answer. This is the `activeRun` half of
   * the web agent's `sync`, exposed over HTTP for the desktop. `null` means
   * nothing is unfinished.
   *
   * A conversation this process never opened is answered from its stored header
   * WITHOUT adopting it: asking "is anything running?" must not move the host's
   * active session out from under another conversation's turn.
   */
  runState?(id?: string): Promise<SessionRunView | null>
  /**
   * Every run this process is holding, for a client's connect snapshot.
   *
   * The desktop keeps several conversations open and shows each one's run
   * indicator, but the event stream only reports CHANGES. A client that
   * (re)connects — a page reload, a webview restart, a transient socket error
   * that makes the shell re-subscribe — therefore knows nothing about the
   * turns already in flight, and only the conversation it happens to have on
   * screen gets repaired by its own `/run-state` query. Every other one keeps
   * reading "paused" (no spinner, a regenerate button) while the host is still
   * working in it. Publishing this list with the first screen lets the client
   * draw every live turn, without guessing which conversations to ask about.
   */
  liveRuns?(): Promise<Array<{ sessionId: string; run: SessionRunView }>>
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
    /** 'auto' | 'dark' | 'light' — what the panel shows and the user cycles. */
    theme: string
    autoCompact: string
    threshold: string
  }
  /**
   * Forget the CONVERSATION (the messages, not just the visible transcript).
   * Called by /new: without it the next run would keep talking to the old context.
   * Allocates a fresh session id immediately and returns it so HTTP clients
   * (desktop) can keep the sidebar id aligned with the JSONL file.
   *
   * `stopActive` (default true) stops the run of the conversation being left.
   * That is right for a terminal, which holds exactly one visible conversation.
   * A multi-conversation client (the desktop) must pass false: creating a chat
   * there is not the same act as abandoning the one that is working.
   */
  newSession?(opts?: NewSessionOptions): string
  /**
   * Parallel child sessions, owned by the feed because it owns the run slot.
   *
   * The host routes and the desktop speak only these methods; the coordinator
   * (claims, locks, merge) stays behind them.
   */
  parallelCreate?(
    parentId: string,
    prompt: string,
    opts?: {
      modelId?: string
      model?: string
      reasoningEffort?: string
      baseUrl?: string
      apiKey?: string
      wireFormat?: RunOptions['wireFormat']
      aside?: boolean
      title?: string
    },
  ): Promise<{ ok: boolean; id?: string; message?: string }>
  parallelList?(parentId: string): ParallelTask[]
  parallelOne?(childId: string): ParallelTask | null
  parallelCancel?(childId: string): boolean
  parallelSeen?(childId: string): boolean
  parallelRemove?(childId: string): Promise<boolean>
  /** Restore completed children from JSONL headers after a restart. */
  parallelHydrate?(): Promise<void>
  /** Snapshot for the desktop's reconnect: every known child, grouped by parent. */
  parallelAll?(): ParallelTask[]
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
   * Finish a turn a host restart interrupted, with the restart report as the
   * result of the tool call that was running.
   *
   * Unlike `resume`, this knows the tool call that never returned: it appends a
   * matching `role:tool` message, settles the visible tool block, and continues
   * the turn without adding another user message. `'nothing'` means there is no
   * unfinished turn to wake (already finished, or the conversation is gone).
   */
  wakeAfterRestart?(input: RestartWakeInput): Promise<RestartWakeOutcome>
  /**
   * Drop the last assistant turn and run the user turn that produced it again.
   *
   * The web agent's `regenerate`: the aborted run is awaited, history and
   * transcript are trimmed to the last user turn (inclusive), and a fresh run
   * answers it. `'nothing'` when there is no user turn to regenerate.
   */
  regenerate?(sessionId?: string, opts?: RunOptions): Promise<RegenerateOutcome>
  /**
   * Edit a user turn counted from the end (0 = last), trim history and
   * transcript to that turn, persist the trimmed snapshot, and re-run it.
   * `'nothing'` when the target turn does not exist or input is invalid.
   */
  editAndResend?(sessionId: string | undefined, opts: EditResendOptions): Promise<RegenerateOutcome>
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
   * Drop servers whose declaring plugin is no longer installed.
   *
   * Uninstall leaves no unload behind, so `dropPluginServers` never runs for it;
   * the caller passes the plugin set the loader found and gets back the ids that
   * outlived their plugin.
   */
  pruneOrphanPluginServers?(knownPlugins: readonly string[]): string[]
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
   * Is this module present AND switched on?
   *
   * `moduleApi(id)` answers "is the capability registered", which stays true
   * after the switch is turned off — a route that must refuse while disabled
   * asks this instead of inferring it from a successful `moduleApi` lookup.
   */
  isModuleEnabled?(id: string): boolean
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
   * Skill market: search, preview and install from GitHub / ClawHub.
   *
   * Optional like the rest of the desktop-only surface: the slim CLI feed has no
   * market panel, and the host route answers 503 rather than pretending.
   * Installation goes through the HUB (`addServer`) so the result is an ordinary
   * `transport: 'file'` server row, and emits `plugins_updated` for other windows.
   */
  pluginMarketSearch?(req: SkillMarketSearchRequest): Promise<SkillMarketSearchResult>
  pluginResolveSkill?(req: SkillResolveRequest): Promise<SkillResolveResult>
  pluginInstallSkill?(req: SkillInstallRequest): Promise<SkillInstallResult>
  /**
   * The shipped skill books, for the settings page.
   *
   * Builtin only, in manifest order. The desktop edits a book's whole `SKILL.md`
   * through the two methods below; a book the user installed from a market is
   * not in this list and its id is refused, so the override layer can never be
   * pointed at content the program does not own.
   */
  builtinSkills?(): BuiltinSkillRow[]
  /** One book in full. `null` for an id that is not a declared builtin book. */
  readBuiltinSkill?(id: string): BuiltinSkillDetail | null
  /**
   * Write the override (`.edited/SKILL.md`) and refresh the declaration, so the
   * prompt index advertises the new description from the next run.
   *
   * Empty text means "restore the shipped book". Saves for one id are
   * serialised: two windows writing the same book must not interleave a write
   * with a meta update from the other.
   */
  saveBuiltinSkill?(id: string, text: string): Promise<BuiltinSkillDetail | null>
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
  /**
   * Is a run holding this conversation's slot right now?
   *
   * `run()` silently ignores a second call, which is right for a terminal that
   * cannot produce one — but an HTTP caller used to get `{ok:true}` for a
   * message that was never started. The host route asks this first and answers
   * 409 instead.
   */
  isRunning(sessionId?: string): boolean
}

/**
 * What the model is told when a stopped turn is continued.
 *
 * The same wording the web agent appends on resume: the history is intact, but
 * an answer was cut off mid-way, so the model needs to be told to finish it
 * rather than start over.
 */
