import type { StreamBlock, AgentState, TopMetrics, HitlData } from '../ui-state/model.js'
import type { ParallelTask } from './parallel/types.js'
import type { PluginLifecycle, MountRequest, ServerRow, ServerState } from '../plugin/model.js'
import type { Goal } from '../plugins/goal/store.js'
import type { Plan } from '../plugins/plan/store.js'
import type { DesignTree } from '@waw/shared-types'
import type { TaskSummary } from '../agent/task-registry.js'
import type { Report } from '../report/types.js'
import type { Suggestion } from '../suggest/types.js'

/**
 * Authoritative context accounting, mirroring the web agent's `context_stats`.
 * `compressing` means a background model summary is in flight; `compressed`
 * means the current history is (partly) represented by a summary.
 */
export interface ContextStats {
  /** Monotonic per-session sequence number unifying stats & compaction events. */
  seq?: number
  usedTokens: number
  limitTokens: number
  thresholdTokens: number
  compressed: boolean
  compressing?: boolean
  /**
   * The conversation is held ON this compaction and resumes by itself when it
   * finishes. With explicit blocking compaction, every active compaction sets
   * both `compressing: true` and `blocking: true`.
   */
  blocking?: boolean
  /** Explicit compaction stage on the unified timeline. */
  phase?: 'idle' | 'compacting' | 'done'
  /** Unified token count immediately before compaction started. */
  beforeTokens?: number
  /** Tokens reclaimed by the completed compaction (`beforeTokens - usedTokens`). */
  savedTokens?: number
  /** Whether the compaction module is live (an off switch is visible, not inferred). */
  enabled?: boolean
  /**
   * The endpoint reported this count (OpenAI usage frame, Anthropic
   * message_start/delta, Responses response.completed) instead of it being
   * estimated. `usedTokens` is then exact for the request just made.
   */
  measured?: boolean
  /** The estimate that accompanied a measured count, for calibration. */
  estimatedTokens?: number
  /** What the request carried before the transcript, split for display. */
  promptTokens?: number
  toolTokens?: number
  historyTokens?: number
  reason?:
    | 'run-start'
    | 'run'
    | 'threshold'
    | 'summary-ready'
    | 'fallback'
    | 'hard-limit'
    | 'manual'
    | 'resume'
    | 'disabled'
}

/**
 * The unified event contract between the agent kernel and the TUI frontend.
 * Every transition the kernel can report — stream blocks, agent state, metrics,
 * HITL prompts, and plugin lifecycle — is a discriminated union member, so the
 * feed subject and the reducer mapper handle them uniformly.
 */
/**
 * Which conversation/run an event belongs to.
 *
 * The host runs one run per conversation (different conversations run
 * concurrently), but the UI can switch sessions while a run is in flight.
 * Without these tags every block was written into whatever session the user
 * happened to be looking at — two conversations visibly merged. The feed stamps
 * the id captured at RUN START (not the current selection), plus a per-run
 * `requestId` so the client can bind and route exactly like the web agent.
 */
type SessionScoped = { sessionId?: string; requestId?: string }

/**
 * The event names are deliberately the WEB AGENT's names wherever the fact is
 * the same (`run_started`, `run_timing`, `run_ended`, `interrupted`, `queued`,
 * `goal_updated`, `plan_updated`, `goal_iteration`, `session_updated`,
 * `plugins_updated`, `context_stats`, `hitl_resolved`). The two transports are
 * allowed to differ (SSE here, WebSocket there); the vocabulary is not, so a
 * client written against one runtime reads the other.
 *
 * The streamed CONTENT is the one place this contract projects rather than
 * mirrors: web sends `token` / `thinking` / `tool_call` / `tool_result`
 * separately, while `block` is their coalesced rendering form (one transport
 * frame per UI block, which is also what the host's delta coalescer needs to
 * stay bounded). `WEB_EVENT_CARRIERS` below records that mapping explicitly and
 * a test fails when the web contract grows a member this file has not accounted
 * for.
 *
 * `memory_sync` / `history_page` are carried by the transport instead of the
 * event stream: reconnecting with `GET /events?after=<seq>` replays exactly the
 * missed frames, and history is paged over `POST /sessions/history`. The
 * mapping names `history` as their carrier so the omission is a decision, not a
 * gap.
 */
export type AgentEvent = SessionScoped &
  (
    | { type: 'block'; block: StreamBlock }
    /**
     * `reason` on the terminal `done` state is the wire's own stop reason
     * (`end_turn`, `stop`, `max_tokens`, `eof`, …), forwarded so the SSE
     * `run_ended` frame says why the run finished.
     */
    | { type: 'state'; state: AgentState; reason?: string }
    | { type: 'metrics'; metrics: Partial<TopMetrics> }
    | ({ type: 'context_stats' } & ContextStats)
    /**
     * A run began. `startedAt` is ISO so a client that reconnects can continue
     * the elapsed-time display instead of restarting it at zero.
     */
    | {
        type: 'run_started'
        startedAt: string
        /** The model this run actually talks to (not the process default). */
        model?: string
        effort?: string
        /** Context ceiling/threshold frozen for this run, as on the web agent. */
        limitTokens?: number
        thresholdTokens?: number
      }
    /**
     * Active work timing, emitted when a run's closing block lands.
     * `elapsedMs` is wall-clock for the whole run; the per-phase split is in the
     * close block's `stats`.
     */
    | { type: 'run_timing'; elapsedMs: number; endedAt: string }
    /**
     * A run settled. `interrupted` means it can still be resumed; `error` is a
     * failure to retry. The web agent only has done/interrupted because its
     * errors arrive as a separate `error` event; both are emitted here.
     */
    | { type: 'run_ended'; outcome: 'done' | 'interrupted'; reason?: string }
    /** A run was stopped by someone, and why. */
    | {
        type: 'interrupted'
        reason: 'user_interrupt' | 'client_abort' | 'regenerate' | 'disconnect'
      }
    /** A model or transport error. The message is the one the user needs to read. */
    | { type: 'error'; message: string }
    /**
     * The model renamed this conversation through `session::set_title`.
     * Hosts that persist metadata already wrote it; the event is how the live
     * sidebar learns without polling `/sessions`.
     */
    | { type: 'session_updated'; title: string }
    | ({ type: 'hitl' } & HitlData)
    | { type: 'hitlDone'; id: string }
    /**
     * Some client answered a HITL question.
     *
     * Every other viewer of the conversation must close the same dialog, not
     * only the one that sent the answer — the web agent broadcasts this for the
     * same reason. `callId` is the bare tool-call id (`hitl-<callId>` removes the
     * prefix) so a client can match its own per-call card without parsing.
     */
    | { type: 'hitl_resolved'; id: string; callId?: string }
    /** A message typed mid-run joined the run's action queue. */
    | { type: 'queued'; seq: number; text: string }
    /** The session goal changed (the mechanism owns the state; carried verbatim). */
    | { type: 'goal_updated'; goal: Goal | null }
    /** The session plan changed. */
    | { type: 'plan_updated'; plan: Plan | null }
    /**
     * The session's design tree changed (whole tree; the pane replaces it).
     *
     * TUI-only, like `report_updated`: the web agent has no design pane, so
     * there is deliberately no `WEB_EVENT_CARRIERS` row to mirror.
     */
    | { type: 'design_tree_updated'; tree: DesignTree | null }
    /**
     * A tool changed a project's engineering tree (snapshot, checkout, merge,
     * increment). A client that shows the node tree refetches on this instead of
     * polling; `root` is the project the change landed in, which may differ
     * from the session's own workspace when it is bound elsewhere.
     */
    | {
        type: 'tree_changed'
        root: string
        nodeId?: string
        reason: 'snapshot' | 'checkout' | 'merge' | 'increment' | 'git'
      }
    /**
     * A report block in the desktop's right pane changed.
     *
     * TUI-only for now: the web agent has no report pane, so there is no
     * `WEB_EVENT_CARRIERS` row to mirror. The whole block is carried because the
     * pane renders one block per event and never merges fields.
     */
    | { type: 'report_updated'; report: Report }
    /**
     * The clickable next steps at the end of the last turn (`ui::suggest`), or
     * null when they became stale.
     *
     * TUI-only like `report_updated`: the web agent has no end-of-reply chips,
     * so there is no `WEB_EVENT_CARRIERS` row to mirror. The whole suggestion
     * is carried because the reader either replaces it or clears it; nothing
     * merges field by field.
     */
    | { type: 'suggestions'; suggestion: Suggestion | null }
    /** The pursuit loop advanced one goal iteration. */
    | { type: 'goal_iteration'; iteration: number }
    /** The plugin/tool set changed; a client can refetch rather than poll. */
    | { type: 'plugins_updated'; ts: number; reason?: string }
    /**
     * A background task changed state (emitted by the tasks mechanism).
     *
     * TUI-only: the web agent has no detached shell jobs, so there is no
     * counterpart to mirror and deliberately no `WEB_EVENT_CARRIERS` row — the
     * same convention the other TUI-only events follow. The summary is carried
     * whole so a client renders the row without a fetch.
     */
    | { type: 'task_updated'; task: TaskSummary }
    /**
     * A background task's notice joined the conversation as model input.
     *
     * Carried as its own event because the text is not a person's message: the
     * client that sent it never echoed it, so a client that only renders its own
     * sends would show the next answer out of nowhere. The text is verbatim — it
     * is exactly what the model received.
     */
    | { type: 'task_notice'; text: string }
    /**
     * A parallel child session appeared or changed state.
     *
     * Addressed to the PARENT (`sessionId = parentId`), because the desktop
     * groups children under the main conversation. The child's own block/run
     * events still carry the child id, so its transcript streams separately.
     */
    | { type: 'parallel_started'; task: ParallelTask }
    | { type: 'parallel_updated'; task: ParallelTask }
    | { type: 'parallel_merged'; parentId: string; childId: string; block: StreamBlock }
    | { type: 'parallel_removed'; parentId: string; childId: string }
    /** A workflow run changed state (emitted by the workflow mechanism). */
    | {
        type: 'workflow_run_updated'
        runId: string
        status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'
      }
    | { type: 'pluginMount'; request: MountRequest }
    /**
     * A plugin's lifecycle. `uiId`/`lifecycle`/`pids` are the UI-plugin form (a
     * mounted surface reporting on itself); `server` is the TOOL-server form, which
     * has no surface and so carries its whole row — transport, state, tool count.
     *
     * `lifecycle` is the UNION of both vocabularies rather than just the UI one: a
     * mounted UI reports `boot` while a plain server is `idle`, and translating one
     * into the other here would make the event claim something untrue about the
     * plugin (an idle server is not "booting").
     */
    | {
        type: 'pluginStatus'
        uiId: string
        lifecycle: PluginLifecycle
        pids?: number[]
        server?: undefined
      }
    | { type: 'pluginStatus'; uiId: string; lifecycle: ServerState; server: ServerRow }
    | { type: 'pluginUnmount'; uiId: string }
    | { type: 'pluginServers'; servers: ServerRow[] }
  )

/** The event type a web event travels as on this transport. */
type Carrier = AgentEvent['type'] | 'history'

/**
 * Every member of the web agent's `AgentStreamEvent`, and how this contract
 * carries the same fact.
 *
 * This is not documentation that can drift: `tui/test/web-event-parity.test.ts`
 * reads `packages/shared-types/src/index.ts`, extracts the union's members, and
 * fails when one is missing here (or when this table names a member the web
 * contract no longer has). Add a row — and, where the fact is new, the event —
 * instead of weakening the test.
 */
export const WEB_EVENT_CARRIERS = {
  token: 'block',
  thinking: 'block',
  tool_call: 'block',
  tool_result: 'block',
  human_in_the_loop: 'hitl',
  hitl_resolved: 'hitl_resolved',
  done: 'run_ended',
  error: 'error',
  interrupted: 'interrupted',
  memory_sync: 'history',
  history_page: 'history',
  goal_updated: 'goal_updated',
  plan_updated: 'plan_updated',
  goal_iteration: 'goal_iteration',
  run_started: 'run_started',
  context_stats: 'context_stats',
  run_timing: 'run_timing',
  run_ended: 'run_ended',
  // A run's own explanation for stopping (web appends a system bubble). The TUI
  // carries the same fact as a meta block inside the stream.
  notice: 'block',
  // The web agent retracts what a failed attempt streamed before re-issuing it.
  // The TUI never commits that text (it is held until the turn ends), so the
  // retry is explained by a meta block instead.
  retract: 'block',
  queued: 'queued',
  plugins_updated: 'plugins_updated',
  session_updated: 'session_updated',
  workflow_run_updated: 'workflow_run_updated',
} as const satisfies Record<string, Carrier>
