// agent/types.ts — kernel-wide contracts.
//
// ToolDefinition/CallToolResult stay self-contained (the kernel forks from
// agent-service), but pure wire leaves shared with the desktop shell come from
// `@waw/shared-types` (see tui-wire.ts there).
import type {
  TuiAttachmentMeta,
  TuiCompactionSummary,
  TuiFileEdit,
  TuiNotice,
  TuiTaskOrigin,
} from '@waw/shared-types'
import type { LlmMessage, LlmOpenAiTool, LlmStreamItem, LlmUserContent } from '@waw/llm-compat'
import type { ActionQueue, TurnAttachment } from './action-queue.js'
export type { TurnAttachment }
import type { ContextSummaryPort } from './context-summary.js'
import type { NoticeContext } from './notice.js'
import type { LlmProvider } from './llm.js'

/** Tool definition (MCP-shaped, used by the registry and OpenAI tool schema). */
export interface ToolDefinition {
  name: string
  description?: string
  inputSchema: {
    type: 'object'
    properties?: Record<string, unknown>
    required?: string[]
    additionalProperties?: boolean
  }
  source?: 'builtin' | 'mcp' | 'skill' | 'plugin'
  category?: string
  usage?: string
  /**
   * This tool's call may be suspended into a background task.
   *
   * Advertised so a client can offer "run in background" for the tools that can
   * honour it, rather than guessing from the name. Only `shell::exec` sets it
   * today; the field exists so the next one does not need a protocol change.
   */
  backgroundable?: boolean
  /**
   * Which machine this tool's effects belong on.
   *
   * `workspace` means "the machine that holds the conversation's workspace": a
   * remote-bound session must execute it through the remote agent, never here.
   * The default is `host` — a tool that touches session state, the LLM hub, the
   * plugin store or the user's own browser is not made remote-safe by accident.
   *
   * This is the declaration the router reads. Before it existed, remote support
   * was a hardcoded name set inside one desktop plugin, so a new fs-like tool
   * ran on the WRONG MACHINE without anyone noticing.
   */
  scope?: 'host' | 'workspace'
  /**
   * The handler itself knows how to reach a bound remote workspace.
   *
   * `scope: 'workspace'` normally means "the router executes this through an
   * adapter". A handler that owns that routing (shell policy/approval, a task
   * that delegates to shell, spec IO) declares this instead, so the router
   * leaves the call alone while availability still follows the transport.
   */
  remoteHandler?: true
  /**
   * This tool has no workspace/session side effects and may execute in parallel
   * with adjacent read-only calls from the same model turn.
   */
  readOnly?: boolean
}

/** One file this run wrote: display path plus counted line delta（见 `TuiFileEdit`）。 */
export type FileEditSummary = TuiFileEdit

/** Post-tool hook report (SyntaxGuard / LineCountGuard); always for UI, inject=true also appended into content for the model. */
export interface ToolHookReport {
  pluginId: string
  name: string
  status: 'pass' | 'fail' | 'skip'
  inject: boolean
  summary: string
  detail?: string
}

/**
 * One file a tool wrote, as the TOOL itself measured it.
 *
 * Counting from the tool's own knowledge (the patch it applied, the path it
 * wrote) is exact where the executor's name-and-redirect heuristics are not: a
 * multi-file patch is several rows, and a patch that deletes a file never has
 * to be mistaken for an edit of the first header.
 */
export interface ToolFileEdit {
  /** Absolute or workspace-relative; the executor turns it into a display path. */
  path: string
  added: number
  removed: number
  /** The file changed, but this tool cannot say by how many lines. */
  unknown?: boolean
}

/** MCP-style tool result. */
export interface CallToolResult {
  content: Array<{ type: 'text'; text: string } | { type: 'json'; json: unknown }>
  isError?: boolean
  hooks?: ToolHookReport[]
  /** Files this call wrote, when the tool measured them itself. */
  edits?: ToolFileEdit[]
  /**
   * The call was suspended into a background task instead of finishing.
   *
   * Structured rather than only embedded in the text: the runner copies the id
   * onto both tool blocks so a client can show "background task" on the card
   * without parsing the JSON body, which is capped and truncated.
   */
  task?: { id: string; status: string }
}

/** Session-level advertise switch, shared with `shell::disable` / `shell::enable`. */
export interface ToolSurfaceView {
  /** Admit a runtime-registered tool to this run's advertise list. */
  advertise(names: string[]): string[]
  disable(name: string): void
  enable(names: string[]): string[]
  enableAll(): string[]
  statusSnapshot(): {
    disabled: string[]
    advertised: string[]
    builtins: string[]
    externa: string[]
  }
}

/** Tool execution context. */
export interface ToolContext {
  requestId: string
  signal: AbortSignal
  /** Workspace root — enforced by the fs/shell path fences. */
  workspaceRoot: string
  /** Current run's session id (plan/goal/title scoping). */
  sessionId?: string
  /** The mechanism run that owns this call (workflow units carry one). */
  origin?: TuiTaskOrigin
  /** Present in a real run; absent in unit tests that call a handler directly. */
  toolSurface?: ToolSurfaceView
  /**
   * Rename THIS conversation. Bound per run, so a title chosen while two
   * conversations are in flight lands on the one whose model asked for it.
   */
  onSessionTitle?: (title: string) => void
  /** User approved this shell command via HITL — skip the blacklist. */
  bypassShellBlacklist?: boolean
  /** User approved this tool name via HITL — skip the tool blacklist. */
  bypassToolBlacklist?: boolean
  /**
   * The user answered THIS tool's own confirmation prompt.
   *
   * Separate from `bypassToolBlacklist`: overriding a configured blacklist is
   * not the same yes as "restart the host", and a tool that requires the latter
   * must not treat the former as one.
   */
  confirmApproved?: boolean
}

/** Tool handler: parse args, run, return an MCP result. */
export type ToolHandler = (
  args: Record<string, unknown>,
  ctx: ToolContext,
) => Promise<CallToolResult>

/** A registered tool (definition + handler). */
export interface RegisteredTool {
  definition: ToolDefinition
  handler: ToolHandler
}

/** OpenAI tool schema (parameters = inputSchema). */
export type OpenAiTool = LlmOpenAiTool

/** One selectable answer offered by an ask_human prompt. */
export interface HitlOption {
  value: string
  label: string
  description?: string
}

/** A pending human-in-the-loop question. `id` maps to HitlData.id / feed.respond. */
export interface PendingHitl {
  id: string
  callId: string
  kind: 'shell_approval' | 'tool_approval' | 'ask_human'
  prompt: string
  /** ask_human's candidate answers; every surface also offers a custom answer. */
  options?: HitlOption[]
  shell?: { command: string; matchedRule: string }
}

/** Snapshot handed to persistence after each LLM turn. */
export interface TurnSnapshot {
  messages: LlmMessage[]
  blocks: StreamBlock[]
  title: string
  /**
   * Text the current round has streamed but not yet committed.
   *
   * The runner holds body text until the round's tool-call set is known, so a
   * checkpoint taken mid-answer had none of it and a killed host lost everything
   * written so far. Carried here (never inside `blocks`: a transcript must only
   * hold confirmed lines) so the session file can keep it as a draft.
   */
  pendingText?: string
}

/** Per-run active-work accounting, measured by the runner and folded into the
 *  conversation ledger when the close block lands. HITL human waits excluded. */
export interface CloseStats {
  /** Active work total = llmMs + toolMs. */
  durationMs: number
  /** Time spent streaming model responses. */
  llmMs: number
  /** Time spent executing tools (approval re-runs included). */
  toolMs: number
  /** Number of tool calls executed this run. */
  toolCount: number
}

/** Block shape the UI renders (structurally identical to ui-state/model's StreamBlock). */
export type StreamBlock =
  | {
      kind: 'user'
      text: string
      /**
       * Files sent with this turn (names/sizes only — bytes never enter the
       * transcript). Present on a queued interjection too: without it a queued
       * screenshot disappeared from the reloaded conversation.
       */
      attachments?: TuiAttachmentMeta[]
    }
  | { kind: 'open'; label: string }
  | { kind: 'thinking'; text: string }
  | { kind: 'text'; text: string }
  | {
      kind: 'tool'
      name: string
      status: 'run' | 'done' | 'err'
      /**
       * The model's tool-call id. Present for a real call, so a client can pair
       * the run block with its result (and with HITL) the way the web agent
       * pairs `tool_call` and `tool_result` by `callId`; absent on blocks read
       * back from old transcripts that predate the field.
       */
      callId?: string
      durationMs?: number
      note?: string
      /** Model-authored one-liner (`args.description`), separate from `note`. */
      intent?: string
      output?: string
      /**
       * Post-tool hook reports (SyntaxGuard / LineCountGuard), only on the
       * finished block. The web agent's `tool_result` event carries these on
       * its `CallToolResult`; the block transport has no such event, so they
       * ride the block instead — without them the guards run invisibly.
       */
      hooks?: ToolHookReport[]
      /**
       * The reasoning of the model turn that issued this call, stamped by the
       * run loop. The desktop's tool card shows it as the "think" beat beside
       * the call; as with `hooks`, the block is the only carrier on this
       * transport. Parallel calls of one turn share the text.
       */
      thinking?: string
      /** Wall span of that reasoning: first delta → end of the model turn. */
      thinkingMs?: number
      /**
       * The patch an apply-patch call is about to run (≤ 64 KiB, normalized to
       * LF). The desktop's code-changes pane draws this; `note` is far too
       * short to reconstruct it, and the tool's output only names the file.
       * Present on both the run and the done block, because the done block
       * replaces the run block when a turn settles.
       */
      diff?: string
      /** The patch was longer than the cap and `diff` is a prefix of it. */
      diffTruncated?: boolean
      /**
       * This call was detached into a background task with this id.
       *
       * Present on BOTH the run and the done block: the task outlives the
       * block, and the card must keep pointing at it after the turn settles.
       */
      taskId?: string
    }
  | { kind: 'close'; label?: string; stats?: CloseStats }
  | {
      kind: 'meta'
      text: string
      err?: boolean
      metaKind?: 'compaction' | 'file-edits' | 'notice'
      /** Structured notice when `metaKind === 'notice'`; `text` stays for CLI. */
      notice?: TuiNotice
      /**
       * The run's written files, when this note is the edit tally.
       *
       * `text` stays the CLI's rendering of the same fact; a structured client
       * (the desktop) draws a change card from `files` and ignores `text`, so
       * the host is the only place that decides what the tally contains.
       */
      files?: FileEditSummary[]
      /**
       * Structured compaction summary when `metaKind === 'compaction'`.
       * Desktop renders a visual CompactionCard from this; `text` stays for CLI.
       */
      compaction?: TuiCompactionSummary
    }
  /**
   * A completed parallel child session, as a card in the PARENT transcript.
   *
   * UI-only: it is persisted with the parent's blocks but never enters the
   * parent's messages. The model gets a bounded runtime notice instead, so a
   * child cannot blow up the parent's context with its own tool history.
   */
  | {
      kind: 'parallel'
      childId: string
      title: string
      prompt: string
      status:
        | 'starting'
        | 'running'
        | 'waiting_lock'
        | 'awaiting_hitl'
        | 'done'
        | 'failed'
        | 'interrupted'
      summary?: string
      summarySource: 'tool' | 'fallback' | 'none'
      files: Array<{
        path: string
        added: number
        removed: number
        note?: string
        unverified?: boolean
      }>
      conflicts?: string[]
      startedAt: number
      endedAt?: number
      mergedAt: number
    }

/** Parameters for one agent run. `deps` is passed separately to runAgent. */
/**
 * Per-run overrides of the composition's runtime.
 *
 * Read at the start of ONE run and merged over the process defaults, so two
 * conversations can run on different models at the same time. The web agent's
 * `run` message carrying `modelId` / `reasoningEffort` is the same idea, and it
 * is why this is an override object rather than a second mutable global.
 */
/** Callback port for persisting pre-compaction folded messages outside the pure runner. */
export type CompactionArchiveSaver = (input: {
  mode: 'model-summary' | 'extractive' | 'tool-trim'
  messages: LlmMessage[]
  summary: string
  keptCount: number
  historyBeforeTokens: number
  historyAfterTokens: number
  historyReductionPct: number
  beforeTokens: number
  afterTokens: number
}) => Promise<string | null>

export interface RunRuntimeOverrides {
  llm?: LlmProvider
  contextTokens?: number
  autoCompact?: boolean
  compactThreshold?: number
  compactionMode?: 'summary' | 'extractive'
  contextSummary?: ContextSummaryPort
  hardLimitThreshold?: number
  /** Provider-calibrated multiplier shared with the feed's context meter. */
  contextCalibration?: number
  /** Live per-turn getters so long multi-step runs pick up updated calibration & settings. */
  getContextCalibration?: () => number
  getCompactThreshold?: () => number
  getContextTokens?: () => number
  getAutoCompact?: () => boolean
  /** Persist pre-compaction folded messages and return an archive ID readable via tool. */
  saveCompactionArchive?: CompactionArchiveSaver
  /** The history entering this run is already summarized. */
  contextCompressed?: boolean
  onSessionTitle?: (title: string) => void
  /**
   * The conversation's cumulative file-edit ledger.
   *
   * The runner records writes into it; the feed keeps it across runs so a
   * parallel child can read what the main session has changed, and the merge
   * card can show the authoritative file list.
   */
  fileEdits?: import('./file-edit-ledger.js').FileEditLedger
  /** Endpoint facts stamped on structured notices for this run. */
  noticeContext?: NoticeContext
}

/** The per-run facts a parallel child's system prompt needs. */
export interface ParallelRunContext {
  parentId: string
  childId: string
  /** The parent's current objective, already bounded by the caller. */
  parentObjective: string
  /** The child's own task text (same as `RunParams.prompt`). */
  taskPrompt: string
}

export interface RunParams {
  prompt: string
  /**
   * The turn's label in the transcript, when `prompt` is a program expansion.
   *
   * Stored on the user block instead of the prompt so the transcript a client
   * re-reads later says `/init`, not the instruction it triggered. The model
   * still gets `prompt`.
   */
  displayPrompt?: string
  /**
   * Files sent with this turn.
   *
   * Structural rather than imported from `local/`: the kernel must not depend on
   * the storage layer, and the host's stored attachment already has this shape.
   * The runner turns images into `image_url` parts and names every other file's
   * local path, so the model can read it.
   */
  attachments?: TurnAttachment[]
  /**
   * Prebuilt content for the user turn.
   *
   * Supplied by the attachment mechanism through `inputEnrich`; absent means the
   * runner sends `prompt` as plain text (the mechanism is off, or there is
   * nothing to attach).
   */
  userContent?: LlmUserContent
  /**
   * The history already ends with the turn being answered.
   *
   * Regenerate keeps the last user message in `messages` and re-runs it, so the
   * runner must not push the prompt as a second user turn. The prompt is still
   * the title hint, which is why it is not simply empty.
   */
  suppressUserTurn?: boolean
  /** The session this run belongs to; tools use it for session-scoped state. */
  sessionId?: string
  /** The mechanism run that owns this turn (workflow unit / integration). */
  origin?: TuiTaskOrigin
  signal: AbortSignal
  messages: LlmMessage[]
  /** Re-evaluated every LLM call so the surface gating stays current. */
  tools: () => LlmOpenAiTool[]
  workspaceRoot: string
  systemPrompt?: string
  /** Resolve when the user answers the HITL id. */
  onHtl: (id: string, prompt: string, options?: HitlOption[]) => Promise<string>
  /** Fired after each completed LLM turn so composition can persist. */
  onTurnEnd?: (snapshot: TurnSnapshot) => void
  /**
   * Periodic checkpoint while a run is streaming. The session file is otherwise
   * written only in `onTurnEnd`, so a killed host lost the whole turn (and a
   * brand-new conversation had no file at all). Throttled by the runner; the
   * snapshot is a copy so an in-flight save cannot observe later mutations.
   */
  onProgress?: (snapshot: TurnSnapshot) => void
  /**
   * The run's live queue for user messages typed mid-turn. When present, the
   * runner drains it at the start of every turn, merging consecutive entries
   * into one injected user message (plus a priority reminder), so interjections
   * are answered within the same run instead of being dropped.
   */
  actionQueue?: ActionQueue
  /**
   * Runtime notices injected at the start of a turn (a parallel child settled,
   * a claim was preempted). Unlike `actionQueue` these are NOT user requests:
   * they are appended as plain user messages and never wrapped in the
   * "排队请求" envelope.
   */
  notices?: string[]
  /** Present only for a parallel child run; drives the special system prompt. */
  parallel?: ParallelRunContext
  /**
   * Hard cap on model turns for this run (one turn = one LLM round plus the
   * tools it requested). `cmd::subagent` uses it so a dispatched child cannot
   * loop forever; the main conversation leaves it unset.
   */
  maxRounds?: number
  /**
   * Runtime fields this run overrides. Merged over the composition's defaults
   * for the duration of the run only.
   */
  runtime?: RunRuntimeOverrides
  /**
   * Approve every gated tool call for THIS run, and answer `ask_human` without
   * a person (the model is told to decide for itself).
   *
   * Only the host's own unattended flows set this — currently the engineering
   * tree repair run, which the user asked to run "完全自动". It is never read
   * from the generic `/run` request body, so no local client can flip a run
   * into bypassing approvals.
   */
  autoApproveTools?: boolean
}

export type { LlmMessage, LlmStreamItem, LlmOpenAiTool }
