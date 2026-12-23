import { readLlmFileBlock } from '../config/index.js'
import type { Feed, RunOptions } from './types.js'
import { coreApi } from './api-core.js'
import { runApi } from './api-run.js'
import { sessionApi } from './api-session.js'
import { llmApi } from './api-llm.js'
import { normalizeBaseUrl } from './llm-endpoint.js'
import { pluginsApi } from './api-plugins.js'
import { builtinSkillsApi } from './api-builtin-skills.js'
import type { AgentEvent, ContextStats } from './events.js'
import { randomUUID } from 'node:crypto'
import { loadConfig } from '../config/index.js'
import type { AppConfig } from '../config/index.js'
import { createComposition } from '../agent/composition.js'
import type { NativeToolPort } from '../agent/desktop-ports/types.js'
import { WawTools } from '../host/native-tools/waw-tools.js'
import { parseReasoningDialect } from '@waw/llm-compat'
import {
  deleteSessionFile,
  listSessions,
  loadSession,
  recoverDraft,
  repairedTranscript,
  saveSession,
  titleFrom,
} from '../local/history.js'
import { ParallelCoordinator } from './parallel/coordinator.js'
import { registerParallelTools } from './parallel/tools.js'
import type { ParallelTask } from './parallel/types.js'
import { lastUserText } from './parallel/context-snapshot.js'
import { readPlan } from '../plugins/plan/store.js'
import { resolveContentType } from '../local/attachments.js'
import { toServerRow } from '../plugin/server-row.js'
import { createSessionState, stateFor, type SessionState } from './session-state.js'
import { isReasoningLevel, type Reasoning } from '../ui-state/model.js'
import type { SessionConfig } from '../config/session-config.js'
import type { ModuleGroupSpec } from '../core/bootstrap.js'
import { estimateMessageTokens, estimateTokens, type CompactReport } from '../agent/context.js'
import { formatArchivePromptNotice, saveCompactionArchive } from '../agent/compaction-archive.js'
import {
  applyModelSummary,
  compressContextExtractively,
  computeRecentBudgetTokens,
  HARD_LIMIT_RATIO,
  modelCompressContext,
  recentStartForTokens,
  safeRecentStart,
  stampArchiveNotice,
  type ContextSummaryPort,
} from '../agent/context-summary.js'
import { resolveLlm, type LlmProvider } from '../agent/llm.js'
import { configureGuidanceStore } from '../agent/tool-guidance-store.js'
import { readProviders } from '../config/provider-choices.js'
import type { CompositionMode, RuntimeConfig } from '../agent/composition.js'
import type {
  BdyNetdiskPort,
  DocumentPort,
  HostRestartPort,
  NativeShellJobPort,
  TreePort,
} from '../agent/desktop-ports/types.js'
import { resolvePathAgainstRoots } from '../agent/tools/resolve-path.js'
import type { PresentRequestWire } from '../plugin/present-contract.js'
import { ensureBuiltinSkillBooks } from '../plugin-hub/skill-book/seed.js'
import { boundRootFor, localRootFor } from '../agent/session-workspace.js'

/**
 * The result of a manual `/compact`. `note` is the one user-facing sentence;
 * `reason` distinguishes "nothing to do" from "the module is off" and from
 * "a run owns the history right now".
 */
export type { CompactOutcome, RunOptions, ResumeOutcome, RegenerateOutcome, Feed } from './types.js'
export function kernelFeed(
  config?: AppConfig,
  opts: {
    mode?: CompositionMode
    /**
     * The host's bdy-core view. Forwarded to the composition untouched; the feed
     * has no opinion about it, and the CLI passes nothing (it has no child).
     */
    bdy?: BdyNetdiskPort
    /** The host's Rust tool runtime; forwarded to the composition. */
    nativeTools?: NativeToolPort
    /** Native shell jobs for the foreground budget; forwarded to the composition. */
    nativeShell?: NativeShellJobPort
    /** The host's engineering-tree view; forwarded to the composition. */
    tree?: TreePort
    /** The host's document kernel view; forwarded to the composition. */
    document?: DocumentPort
    /** The host's self-restart control; forwarded to the composition. */
    hostRestart?: HostRestartPort
    /** Archive lookup from the host's meta cache (see `DesktopToolPorts`). */
    archivedSessions?: () => Set<string>
    /**
     * A provider to run on instead of resolving one from `config`. Tests inject a
     * deterministic double; production omits it, so the key in force is read from
     * the config on every resolution (a key added mid-session applies next run).
     */
    llm?: LlmProvider
  } = {},
): Feed {
  const cfg = config ?? loadConfig()
  if (!config) {
    // `loadConfig` falls back to a legacy flat apiKey when the active catalogue
    // row has none. That key belonged to the old endpoint, so a keyless active
    // row must not inherit it (an explicit env key remains the user's override).
    const block = readLlmFileBlock(cfg.configDir)
    if (Array.isArray(block.providers) && block.providers.length > 0) {
      const list = readProviders(block)
      const active = list.providers.find((p) => p.id === list.active)
      if (active && !active.apiKey && !process.env.WAW_LLM_API_KEY?.trim()) {
        cfg.llm.apiKey = undefined
      }
    }
  }
  /** The injected provider, honoured wherever a run would resolve one. */
  const fixedLlm = opts.llm
  // The user's edits to built-in tool notes live beside the config, and must be
  // in memory before the first definition is serialized — both the CLI and the
  // desktop host come through here, so `/tools` and the wire agree.
  configureGuidanceStore(cfg.configDir)
  // The shipped skill books have to be on disk BEFORE the composition builds the
  // plugin hub: the hub reads its declarations, and the prompt index advertises
  // whatever it finds there. Seeding later would advertise next boot's books.
  //
  // A config without a skills directory or a plugin store is a hand-built one
  // (tests, embedders) and gets nothing; a failure here must never cost the
  // session, since a book is an aid, not a dependency.
  if (cfg.skillsDir && cfg.plugins?.storePath) {
    try {
      ensureBuiltinSkillBooks({ skillsDir: cfg.skillsDir, storePath: cfg.plugins.storePath })
    } catch {
      /* best-effort: a read-only or missing skills dir is not a boot failure */
    }
  }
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

  const emit = (e: AgentEvent, forSession?: string | null, forRequest?: string): void => {
    // Stamp every event with the conversation/run it belongs to. A run outlives
    // the UI's selection (the user may open another session while it works), so
    // the consumer cannot infer ownership from "whatever is active now".
    const targetSession = forSession === '' ? undefined : forSession
    const resolvedSession =
      targetSession !== undefined
        ? targetSession
        : typeof e.sessionId === 'string' && e.sessionId
          ? e.sessionId
          : activeId
    const tagged = {
      ...e,
      sessionId: resolvedSession || undefined,
      ...(forRequest ? { requestId: forRequest } : {}),
    } as AgentEvent
    subs.forEach((cb) => cb(tagged))
  }

  const emitScoped = (event: AgentEvent, sessionId?: string): void => {
    const caller = typeof sessionId === 'string' && sessionId ? sessionId : undefined
    const explicit =
      typeof event.sessionId === 'string' && event.sessionId ? event.sessionId : undefined
    const sid = caller ?? explicit ?? activeId
    emit(event, sid, sid ? states.get(sid)?.checkpoint?.requestId : undefined)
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
    state.compacting || (state.summaryTask !== null && !state.summaryTask.failed)

  const thresholdTokens = (): number =>
    Math.max(0, Math.floor(runtime.contextTokens * runtime.compactThreshold))

  /**
   * What a request costs before the transcript: system prompt (with the skills
   * index) and the advertised tool schemas. Assigned once the kernel exists —
   * the composition owns what it sends, the feed only reports it.
   */
  let overheadPartsFor: (state: SessionState) => {
    promptTokens: number
    toolTokens: number
  } = () => ({ promptTokens: 0, toolTokens: 0 })

  /**
   * Everything one request carries, as the meter reports it.
   *
   * `calibration` comes from provider-reported usage (`context_stats.measured`):
   * the endpoint's own count divided by the estimate at that moment. It scales
   * every later estimate to the same tokenizer, so the number keeps tracking
   * history growth without jumping back to the raw char-based figure after a
   * measured turn. 1 means "no measurement yet".
   */
  function rawTokenCount(state: SessionState): number {
    const parts = overheadPartsFor(state)
    return parts.promptTokens + parts.toolTokens + estimateMessageTokens(state.history)
  }

  function statsSnapshot(
    state: SessionState,
    over: Partial<ContextStats> = {},
    pendingText = '',
  ): ContextStats {
    const parts = overheadPartsFor(state)
    const k = state.calibration > 0 ? state.calibration : 1
    const promptTokens = Math.round(parts.promptTokens * k)
    const toolTokens = Math.round(parts.toolTokens * k)
    const historyTokens = Math.round(
      (estimateMessageTokens(state.history) + estimateTokens(pendingText)) * k,
    )
    const active = summaryActive(state)
    return {
      seq: state.contextSeq,
      usedTokens: promptTokens + toolTokens + historyTokens,
      limitTokens: runtime.contextTokens,
      thresholdTokens: thresholdTokens(),
      compressed: state.compressed,
      compressing: active,
      blocking: state.compacting,
      phase: state.compacting ? 'compacting' : 'idle',
      enabled: compactionEnabled(),
      promptTokens,
      toolTokens,
      historyTokens,
      ...over,
    }
  }

  function emitStats(
    state: SessionState,
    over: Partial<ContextStats> = {},
    forRequest?: string,
    /** The user turn about to be sent — not in history yet, still on the wire. */
    pendingText = '',
  ): ContextStats {
    state.contextSeq += 1
    const stats = statsSnapshot(state, { seq: state.contextSeq, ...over }, pendingText)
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
   * Is the request the run about to send already over the hard limit?
   *
   * Uses the SAME calibrated `statsSnapshot` scale as the UI meter and the
   * runner's own threshold check so stats and compaction never disagree.
   */
  function overHardLimit(state: SessionState, prompt: string): boolean {
    if (runtime.contextTokens <= 0) return false
    const used = statsSnapshot(state, {}, prompt).usedTokens
    const hardAt = Math.floor(
      runtime.contextTokens * (runtime.hardLimitThreshold ?? HARD_LIMIT_RATIO),
    )
    return used > hardAt
  }

  /**
   * Explicit blocking compaction on the unified context timeline.
   *
   * Runs BEFORE a turn crosses the threshold (or on manual `/compact`), holds
   * the turn explicitly until compaction settles, and emits strictly ordered
   * `phase: 'compacting' (blocking: true)` -> `phase: 'done' (blocking: false)`
   * frames with unified calibrated `beforeTokens` / `usedTokens` / `savedTokens`.
   */
  async function compactBlocking(
    state: SessionState,
    opts: {
      prompt?: string
      force?: boolean
      signal?: AbortSignal
      forRequest?: string
      llm?: LlmProvider
    } = {},
  ): Promise<{
    compacted: boolean
    report: CompactReport | null
    reason: 'summary-ready' | 'fallback' | 'hard-limit' | 'manual' | 'nothing' | 'aborted'
  }> {
    const prompt = opts.prompt ?? ''
    const force = Boolean(opts.force)
    if (!compactionEnabled() || runtime.contextTokens <= 0) {
      return { compacted: false, report: null, reason: 'nothing' }
    }
    if (!force && !runtime.autoCompact) {
      return { compacted: false, report: null, reason: 'nothing' }
    }

    abortSummary(state)
    const before = statsSnapshot(state, {}, prompt).usedTokens
    const threshold = thresholdTokens()
    if (!force && before <= threshold) {
      return { compacted: false, report: null, reason: 'nothing' }
    }

    const overHard = !force && overHardLimit(state, prompt)
    // When already past the 90% hard limit (e.g. fixed overhead alone exceeds 90%),
    // run the synchronous extractive fold directly instead of firing a model summary.
    const startReason: ContextStats['reason'] = force
      ? 'manual'
      : overHard
        ? 'hard-limit'
        : 'threshold'

    const historyRawBefore = estimateMessageTokens(state.history)
    const calibration = state.calibration > 0 ? state.calibration : 1
    const recentTokens = computeRecentBudgetTokens(historyRawBefore)
    const recentStart = safeRecentStart(
      state.history,
      recentStartForTokens(state.history, recentTokens),
    )
    const canModelSummarize = runtime.compactionMode === 'summary' && !overHard && recentStart > 0

    state.compacting = true
    emitStats(
      state,
      {
        compressing: true,
        blocking: true,
        phase: 'compacting',
        beforeTokens: before,
        reason: startReason,
      },
      opts.forRequest,
      prompt,
    )

    let report: CompactReport | null = null
    let usedModelSummary = false
    let folded: { older: import('@waw/llm-compat').LlmMessage[]; summaryBody: string } | null = null
    const captureFolded = (older: unknown[], summaryBody: string): void => {
      folded = {
        older: older as import('@waw/llm-compat').LlmMessage[],
        summaryBody,
      }
    }

    try {
      if (canModelSummarize) {
        const older = state.history.slice(0, recentStart)
        if (older.length > 0) {
          try {
            const sum = await modelCompressContext(opts.llm ?? runtime.llm, older, {
              signal: opts.signal,
            })
            if (opts.signal?.aborted) {
              state.compacting = false
              emitStats(
                state,
                {
                  compressing: false,
                  blocking: false,
                  phase: 'idle',
                  reason: startReason,
                },
                opts.forRequest,
                prompt,
              )
              return { compacted: false, report: null, reason: 'aborted' }
            }
            if (sum.compressed) {
              report = applyModelSummary(state.history, sum.summary, {
                recentStart,
                contextLimitTokens: runtime.contextTokens,
                onFolded: captureFolded,
              })
              usedModelSummary = Boolean(report)
            }
          } catch {
            if (opts.signal?.aborted) {
              state.compacting = false
              emitStats(
                state,
                {
                  compressing: false,
                  blocking: false,
                  phase: 'idle',
                  reason: startReason,
                },
                opts.forRequest,
                prompt,
              )
              return { compacted: false, report: null, reason: 'aborted' }
            }
          }
        }
      }

      if (!report) {
        report = kernel.connectors.compaction.extract
          ? kernel.connectors.compaction.extract(state.history, runtime.contextTokens, 0, {
              ...(overHard ? { hardLimit: true } : {}),
              onFolded: captureFolded,
            })
          : compressContextExtractively(state.history, {
              thresholdTokens: 0,
              contextLimitTokens: runtime.contextTokens,
              ...(overHard ? { hardLimit: true } : {}),
              onFolded: captureFolded,
            })
      }
    } finally {
      state.compacting = false
    }

    if (report) {
      state.compressed = true
      state.historyVersion += 1
      const historyCalBefore = Math.round(historyRawBefore * calibration)
      let historyCalAfter = Math.round(estimateMessageTokens(state.history) * calibration)
      let after = statsSnapshot(state, {}, prompt).usedTokens
      let archiveId: string | undefined
      const foldedSnap = folded as {
        older: import('@waw/llm-compat').LlmMessage[]
        summaryBody: string
      } | null
      if (foldedSnap && foldedSnap.older.length > 0 && cfg.configDir) {
        const preReductionPct =
          historyCalBefore > 0
            ? Math.max(
                0,
                Math.min(
                  100,
                  Math.round(((historyCalBefore - historyCalAfter) / historyCalBefore) * 100),
                ),
              )
            : 0
        try {
          const meta = await saveCompactionArchive(cfg.configDir, {
            sessionId: state.id,
            mode: report.mode ?? 'extractive',
            messages: foldedSnap.older,
            summary: foldedSnap.summaryBody,
            keptCount: report.keptRecent ?? Math.max(0, state.history.length - 1),
            historyBeforeTokens: historyCalBefore,
            historyAfterTokens: historyCalAfter,
            historyReductionPct: preReductionPct,
            beforeTokens: before,
            afterTokens: after,
          })
          archiveId = meta.id
          stampArchiveNotice(
            state.history,
            formatArchivePromptNotice(meta.id, foldedSnap.older.length),
          )
          after = statsSnapshot(state, {}, prompt).usedTokens
          historyCalAfter = Math.round(estimateMessageTokens(state.history) * calibration)
        } catch {
          /* archive persistence is best-effort */
        }
      }
      const historyReductionPct =
        historyCalBefore > 0
          ? Math.max(
              0,
              Math.min(
                100,
                Math.round(((historyCalBefore - historyCalAfter) / historyCalBefore) * 100),
              ),
            )
          : 0
      const enrichedReport: CompactReport = {
        ...report,
        before,
        after,
        historyBefore: historyCalBefore,
        historyAfter: historyCalAfter,
        historyReductionPct,
        ...(force ? { manual: true } : {}),
        ...(archiveId ? { archiveId } : {}),
      }
      const doneReason: 'summary-ready' | 'fallback' | 'hard-limit' | 'manual' = force
        ? 'manual'
        : overHard
          ? 'hard-limit'
          : usedModelSummary
            ? 'summary-ready'
            : 'fallback'
      emitStats(
        state,
        {
          compressed: true,
          compressing: false,
          blocking: false,
          phase: 'done',
          beforeTokens: before,
          savedTokens: Math.max(0, before - after),
          reason: doneReason,
        },
        opts.forRequest,
        prompt,
      )
      return { compacted: true, report: enrichedReport, reason: doneReason }
    }

    emitStats(
      state,
      {
        compressing: false,
        blocking: false,
        phase: 'idle',
        reason: startReason,
      },
      opts.forRequest,
      prompt,
    )
    return { compacted: false, report: null, reason: 'nothing' }
  }

  /** Legacy no-op hook retained only for FeedCtx compatibility. */
  function startSummary(_state: SessionState, _prompt: string): void {
    // Explicit blocking compaction (`compactBlocking`) replaces background summaries.
  }

  /** Legacy no-op hook retained only for FeedCtx compatibility. */
  async function consumeSummary(_state: SessionState, _signal?: AbortSignal): Promise<void> {
    // Explicit blocking compaction (`compactBlocking`) runs inline before each turn.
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
    llm: fixedLlm ?? resolveLlm(cfg, () => effort),
    // Nested turns (workflow Agent nodes, subagents) carry no run of their own,
    // so they ask for the provider of the conversation they belong to — its
    // session tier first, then the process default.
    llmForSession: (sessionId) =>
      fixedLlm ??
      resolveLlm(cfg, () => (sessionId ? states.get(sessionId)?.reasoning : undefined) ?? effort),
    contextTokens: cfg.llm.contextTokens,
    autoCompact: cfg.llm.autoCompact ?? true,
    compactThreshold: cfg.llm.compactThreshold ?? 0.85,
    // A summary needs a model; without a key the extractive fallback is the only
    // honest option. Read from the key, not from a flag frozen at boot.
    compactionMode: cfg.llm.apiKey ? 'summary' : 'extractive',
    hardLimitThreshold: 0.9,
    contextCompressed: false,
    onSessionTitle: (title) => {
      const state = activeState()
      if (state) setSessionTitle(state, title)
    },
    // The same tagging `kernel.bundled.setEmit` gives a mechanism's event: the
    // conversation it names, plus the run currently open on it.
    onEvent: (event, sessionId) => {
      emitScoped(event, sessionId)
    },
  }
  const ownedNativeTools = opts.nativeTools ? null : new WawTools()
  const nativeTools = opts.nativeTools ?? ownedNativeTools ?? undefined
  const kernel = createComposition(cfg, {
    mode: opts.mode ?? 'cli',
    reasoningEffort: () => effort,
    ...(fixedLlm ? { llm: fixedLlm } : {}),
    ...(opts.bdy ? { bdy: opts.bdy } : {}),
    ...(nativeTools ? { nativeTools } : {}),
    ...(opts.nativeShell ? { nativeShell: opts.nativeShell } : {}),
    ...(opts.tree ? { tree: opts.tree } : {}),
    ...(opts.document ? { document: opts.document } : {}),
    ...(opts.hostRestart ? { hostRestart: opts.hostRestart } : {}),
    ...(opts.archivedSessions ? { archivedSessions: opts.archivedSessions } : {}),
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

  overheadPartsFor = (state) => {
    try {
      return kernel.contextOverheadParts(state.id)
    } catch {
      return { promptTokens: 0, toolTokens: 0 }
    }
  }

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
    const endpointOverride = Boolean(opts.baseUrl || opts.apiKey !== undefined || opts.wireFormat)
    if (
      !wantedModel &&
      !opts.provider &&
      !opts.modelId &&
      !endpointOverride &&
      !opts.reasoningDialect &&
      effortOverride === null
    )
      return undefined

    const llm = { ...cfg.llm }
    if (wantedModel) llm.model = wantedModel
    if (rowId) {
      const list = readProviders(readLlmFileBlock(cfg.configDir))
      const row = list.providers.find((p) => p.id === rowId)
      if (row) {
        if (row.model) llm.model = row.model
        if (row.baseUrl) llm.baseUrl = row.baseUrl
        llm.wireFormat = row.wireFormat
        // A keyless row must not inherit the active provider's key: the key is
        // bound to the endpoint it was configured for.
        if (row.apiKey) llm.apiKey = row.apiKey
        else llm.apiKey = ''
      } else if (!wantedModel) {
        // A `modelId` that names no catalogue row is the model name itself. The
        // web agent's ids ARE hub entries, but a caller may reasonably send the
        // literal model; silently dropping it would run the wrong one.
        llm.model = rowId
      }
    }
    // Last, so a caller that names its own endpoint wins over whatever row the
    // process happened to be pointed at (see RunOptions.baseUrl).
    if (opts.baseUrl) {
      const changed = normalizeBaseUrl(opts.baseUrl) !== normalizeBaseUrl(llm.baseUrl ?? '')
      llm.baseUrl = opts.baseUrl
      // The stored key belongs to the configured endpoint; a different
      // endpoint must supply its own key explicitly.
      if (changed && opts.apiKey === undefined) llm.apiKey = ''
    }
    if (opts.apiKey !== undefined) llm.apiKey = opts.apiKey
    if (opts.wireFormat) llm.wireFormat = opts.wireFormat
    if (opts.reasoningDialect) {
      llm.reasoningDialect = parseReasoningDialect(
        opts.reasoningDialect,
        llm.reasoningDialect ?? 'auto',
      )
    }
    const scopedEffort = effortOverride ?? effort
    return {
      provider: fixedLlm ?? resolveLlm({ ...cfg, llm }, () => scopedEffort),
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
      // The file a project-bound conversation previews lives in ITS root; the
      // host's start directory would fence it out and drop the card silently.
      // This is a LOCAL read, so a remote binding keeps the default root.
      const fenced = resolvePathAgainstRoots(localRootFor(sessionId, cfg.workspaceRoot), item.path)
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

  /** 拆到 ./api-*.ts 的动作面通过它访问本次 kernelFeed 的闭包状态。 */
  let apiRef: Feed | null = null
  let parallel: ParallelCoordinator | null = null
  const ctx = {
    get cfg() {
      return cfg
    },
    get effort() {
      return effort
    },
    set effort(value) {
      effort = value
    },
    get sessionConfig() {
      return sessionConfig
    },
    set sessionConfig(value) {
      sessionConfig = value
    },
    get subs() {
      return subs
    },
    get states() {
      return states
    },
    get activeId() {
      return activeId
    },
    set activeId(value) {
      activeId = value
    },
    get activeState() {
      return activeState
    },
    adoptSeq: 0,
    get stateForCall() {
      return stateForCall
    },
    get sessionSaveChain() {
      return sessionSaveChain
    },
    set sessionSaveChain(value) {
      sessionSaveChain = value
    },
    get emit() {
      return emit
    },
    get bootOrigin() {
      return bootOrigin
    },
    set bootOrigin(value) {
      bootOrigin = value
    },
    get moduleGroups() {
      return moduleGroups
    },
    set moduleGroups(value) {
      moduleGroups = value
    },
    get compactionEnabled() {
      return compactionEnabled
    },
    get summaryPortFor() {
      return summaryPortFor
    },
    get summaryActive() {
      return summaryActive
    },
    get thresholdTokens() {
      return thresholdTokens
    },
    get rawTokenCount() {
      return rawTokenCount
    },
    get statsSnapshot() {
      return statsSnapshot
    },
    get emitStats() {
      return emitStats
    },
    get abortSummary() {
      return abortSummary
    },
    get stopRun() {
      return stopRun
    },
    get startSummary() {
      return startSummary
    },
    get consumeSummary() {
      return consumeSummary
    },
    get compactBlocking() {
      return compactBlocking
    },
    get setSessionTitle() {
      return setSessionTitle
    },
    get runtime() {
      return runtime
    },
    get kernel() {
      return kernel
    },
    get disposeNativeTools() {
      return ownedNativeTools ? () => ownedNativeTools.close() : undefined
    },
    get EMPTY_STATE() {
      return EMPTY_STATE
    },
    get llmForRun() {
      return llmForRun
    },
    get presentAssets() {
      return presentAssets
    },
    get presentAnswer() {
      return presentAnswer
    },
    get askPresent() {
      return askPresent
    },
    get parallel() {
      return parallel ?? undefined
    },
    get api() {
      return apiRef as Feed
    },
  }
  const api: Feed = {
    ...coreApi(ctx),
    ...runApi(ctx),
    ...sessionApi(ctx),
    ...llmApi(ctx),
    ...pluginsApi(ctx),
    ...builtinSkillsApi(ctx),
    askPresent,
  }
  apiRef = api

  /**
   * Persist a conversation outside the run loop (a merge, a status change).
   *
   * The run loop has its own writer because it also records checkpoints; this
   * one is for the moments the coordinator changes a child after its run is
   * over. Both go through the same connector, so a disabled session module
   * stops both.
   */
  const persistStateNow = (
    state: SessionState,
    status: 'running' | 'awaiting_hitl' | 'interrupted' | 'done' = 'done',
  ): void => {
    const meta = {
      id: state.id,
      title:
        state.manualTitle ??
        state.parallel?.title ??
        titleFrom(lastUserText(state) || state.parallel?.prompt || ''),
      createdAt: state.startedAt,
      updatedAt: Date.now(),
      workspaceRoot: boundRootFor(state.id, cfg.workspaceRoot),
      run: { status },
      ...(state.parentId ? { kind: 'parallel' as const, parentId: state.parentId } : {}),
      ...(state.parallel ? { parallel: state.parallel } : {}),
    }
    kernel.connectors.session.save({
      meta,
      messages: state.history,
      blocks: state.blocks,
    })
  }

  parallel = new ParallelCoordinator({
    states,
    emit,
    run: (prompt, opts) => api.run(prompt, opts),
    cancelRun: (sessionId) => api.cancel(sessionId),
    ...(kernel.tasks ? { tasks: () => kernel.tasks ?? undefined } : {}),
    planFor: async (sessionId) => {
      const plan = await readPlan(cfg.workspaceRoot, sessionId).catch(() => null)
      if (!plan) return null
      const current = plan.todos.find((todo) => todo.status === 'in_progress')
      return {
        objective: plan.objective,
        currentTodo: current?.title ?? null,
        todos: plan.todos
          .filter((todo) => todo.status !== 'completed' && todo.status !== 'skipped')
          .slice(0, 12)
          .map((todo) => `${todo.status}: ${todo.title}`),
      }
    },
    persist: (state) =>
      persistStateNow(state, state.parallel?.status === 'failed' ? 'interrupted' : 'done'),
    appendBlock: (parent, block) => {
      parent.blocks.push(block)
      emit({ type: 'block', block }, parent.id, parent.checkpoint?.requestId)
      void persistStateNow(parent, 'done')
    },
    notify: (parent, text) => {
      if (parent.controller) {
        parent.notices.push(text)
        return
      }
      // Idle parent: write it into the model's context, but never start a run.
      // The user sees the merge card; the next turn sees the summary.
      parent.history.push({ role: 'user', content: text })
      parent.historyVersion += 1
      void persistStateNow(parent, 'done')
    },
    deleteSession: (childId) => deleteSessionFile(cfg.configDir, childId),
  })
  parallel.setWorkspaceRootFor((sessionId) => boundRootFor(sessionId, cfg.workspaceRoot))
  registerParallelTools(kernel.registry, parallel)

  const coordinator = parallel
  api.parallelCreate = (parentId, prompt, opts) => coordinator.create(parentId, prompt, opts)
  api.parallelList = (parentId) => coordinator.list(parentId)
  api.parallelOne = (childId) => coordinator.one(childId)
  api.parallelCancel = (childId) => coordinator.cancel(childId)
  api.parallelSeen = (childId) => coordinator.seen(childId)
  api.parallelRemove = (childId) => coordinator.remove(childId)
  api.parallelAll = () =>
    [...states.values()]
      .map((state) => state.parallel)
      .filter((task): task is ParallelTask => Boolean(task))

  /**
   * Restore children written by an earlier process.
   *
   * The main conversation list reads headers, but a child is hidden from that
   * list by design; without this pass a restart would show a main session with
   * no record of the parallel work it had done. Runs that were live when the
   * process died are marked interrupted — their controller is gone.
   */
  let parallelHydrated = false
  api.parallelHydrate = async () => {
    if (parallelHydrated) return
    parallelHydrated = true
    const metas = await listSessions(cfg.configDir).catch(() => [])
    for (const meta of metas) {
      if (meta.kind !== 'parallel' || !meta.parentId || states.has(meta.id)) continue
      const loaded = await loadSession(cfg.configDir, meta.id).catch(() => null)
      if (!loaded) continue
      // A child killed mid-answer keeps the text it had written (same rule as a
      // parent conversation: the draft becomes the answer so far).
      const file = recoverDraft(loaded)
      const child = stateFor(states, meta.id, meta.createdAt)
      child.parentId = meta.parentId
      child.history = file.messages
      child.blocks = repairedTranscript(file.messages, file.blocks)
      const stored: ParallelTask = meta.parallel ?? {
        id: meta.id,
        parentId: meta.parentId,
        title: meta.title || '并行任务',
        prompt: '',
        status: 'interrupted',
        createdAt: meta.createdAt,
        startedAt: meta.createdAt,
        files: [],
        conflicts: [],
        locks: [],
        summarySource: 'none',
      }
      const live =
        stored.status === 'starting' ||
        stored.status === 'running' ||
        stored.status === 'waiting_lock' ||
        stored.status === 'awaiting_hitl'
      child.parallel = live
        ? {
            ...stored,
            status: 'interrupted',
            endedAt: stored.endedAt ?? (meta.updatedAt || Date.now()),
          }
        : stored
      child.model = stored.model ?? null
      child.reasoning = isReasoningLevel(stored.reasoning) ? stored.reasoning : null
    }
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
  const deliverWake = (state: SessionState, task: string): void => {
    // The notice is model input, not something the person typed. A client echoes
    // its own message locally, so without this event the runtime's message would
    // only appear in the transcript after a reload — the next answer would look
    // like a reply to a question nobody asked.
    emit({ type: 'task_notice', text: task }, state.id, state.checkpoint?.requestId)
    if (state.controller) {
      state.queue?.push(task)
      return
    }
    api.run(task, { sessionId: state.id })
  }

  kernel.bundled.setWake((task, opts) => {
    const targetId = opts?.sessionId
    const state = targetId ? states.get(targetId) : stateForCall()
    if (state) {
      deliverWake(state, task)
      return { ok: true }
    }
    if (targetId && api.session) {
      // A timer may fire for a conversation the desktop has not opened since the
      // host started (e.g. a scheduled task after a restart). Skipping it would
      // make "scheduled" mean "only if you happen to have that chat open", so
      // load it from disk and deliver once it is adopted.
      void api
        .session(targetId)
        .then(() => {
          const adopted = states.get(targetId)
          if (adopted) deliverWake(adopted, task)
        })
        .catch(() => undefined)
      return { ok: true }
    }
    return { ok: false, reason: 'session is not loaded; wake-up skipped' }
  })

  // A bundled mechanism's own state change (goal/plan/pursuit) becomes a
  // web-shaped event on the conversation it names. The mechanism never sees the
  // run slot, so the feed attaches the conversation and the run open on it —
  // the same tagging every other event gets.
  kernel.bundled.setEmit((event, sessionId) => {
    emitScoped(event, sessionId)
  })
  return api
}

// `toServerRow` lives in `plugin/server-row.ts`: the bundled-plugin runner reads
// the same hub status, and two copies would be two answers to one question.
