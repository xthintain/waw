// 会话界面能派发的全部动作（纯类型，reducer 与测试共用）。
import type { ToolHookReport, TuiCompactionSummary, TuiNotice } from '@waw/shared-types'
import type { BackgroundSelection } from '../plugin/types'
import type {
  ContextStats,
  DialogKind,
  FileChange,
  MessageAttachment,
  Mode,
  Project,
  RunOutcome,
  Session,
  Slot,
  Surface,
  ThinkingPart,
  ToolCard,
} from '../types'

export type Action =
  | { type: 'mode'; mode: Mode }
  | { type: 'dialog'; dialog: DialogKind; section?: string }
  | { type: 'side-pane'; open: boolean }
  /**
   * A progress block arrived for `sessionId`.
   *
   * Opens the dock when that conversation is on screen and its owner has not
   * closed the dock by hand. Emitted by the event map, not by a click, so the
   * model's `ui::report` is visible without the reader knowing the pane exists.
   */
  | { type: 'report-open'; sessionId: string }
  | { type: 'palette'; open: boolean }
  | { type: 'background'; background: BackgroundSelection | null }
  | { type: 'add-session'; session: Session }
  /**
   * Add a conversation the host already created (a branch fork's empty chat, a
   * first-snapshot session). Unlike `add-session` it never steals focus and
   * never closes a dialog: it exists because the work happened elsewhere.
   */
  | { type: 'attach-session'; session: Session }
  | { type: 'rename-session'; id: string; title: string }
  | { type: 'session-model'; sessionId: string; modelId: string | null }
  /** Move a conversation into another project (remote project creation). */
  | { type: 'session-project'; sessionId: string; projectId: string }
  | { type: 'draft'; sessionId: string; draft: string }
  | { type: 'select-session'; id: string }
  | { type: 'select-project'; id: string }
  | { type: 'add-project'; project: Project; session: Session }
  | { type: 'toggle-session-pin'; id: string }
  | { type: 'toggle-session-archive'; id: string }
  | { type: 'delete-session'; id: string }
  | { type: 'toggle-project-pin'; id: string }
  | { type: 'rename-project'; id: string; name: string }
  /** A project became (or stopped being) an engineering tree. */
  | { type: 'project-kind'; id: string; kind: Project['kind'] }
  | { type: 'toggle-project-archive'; id: string }
  | { type: 'delete-project'; id: string }
  | { type: 'running'; running: boolean; sessionId?: string; startedAt?: number }
  /**
   * The host process changed: every run slot it owned is void.
   *
   * Not a per-session `running: false` — a crash leaves no `run_ended` naming
   * the session, so the client has to retire all of them at once.
   */
  | { type: 'host-restart'; sessionIds?: string[] }
  /**
   * The host is confirmed unreachable (not merely disconnected): every call it
   * was holding is dead. Cards must not keep saying `Running` while no process
   * exists to answer them.
   */
  | { type: 'host-lost' }
  | { type: 'stream-gap' }
  | { type: 'clear-transcript'; sessionId: string }
  /**
   * Re-read a conversation's body from the host (after a timeline restore
   * rewrote its JSONL). The body loader only runs while `bodyLoaded` is false,
   * and `replace-messages` refuses to overwrite a rendered transcript — this
   * is the one action allowed to say "what is on screen is stale".
   */
  | { type: 'reload-session'; sessionId: string }
  | { type: 'user'; sessionId: string; id: string; text: string; attachments?: MessageAttachment[] }
  /**
   * A message the runtime injected (a settled background task's notice).
   *
   * Separate from `user` because nobody typed it: it must not title the
   * conversation, and it marks the bubble as coming from the host.
   */
  | { type: 'user-notice'; sessionId: string; id: string; text: string }
  | { type: 'attach'; sessionId: string; attachment: MessageAttachment }
  | { type: 'detach'; sessionId: string; id: string }
  | { type: 'attachments-clear'; sessionId: string }
  /** Regenerate: keep the user turn, drop the answer it got. */
  | { type: 'retry-start'; sessionId: string; id: string }
  /** Edit a user message inline when paused and truncate subsequent turns. */
  | { type: 'edit-user-message'; sessionId: string; messageId: string; text: string }
  | { type: 'assistant'; sessionId: string; id: string }
  | { type: 'assistant-text'; sessionId: string; text: string }
  | { type: 'assistant-text-append'; sessionId: string; text: string }
  | {
      type: 'assistant-stream-commit'
      sessionId: string
      text: string
      thinking: ThinkingPart[]
      /** Buffered output size, fed to the tok/s meter. */
      chars: number
      /** Token estimate for the same content (CJK-aware). */
      tokens: number
      /** Generation time the buffer measured between its deltas. */
      activeMs: number
    }
  /** Structured compaction card event rendered inline instead of plain text prose. */
  | {
      type: 'assistant-compact-note'
      sessionId: string
      text: string
      compaction?: TuiCompactionSummary
    }
  /**
   * Files this turn wrote, as the host's edit tally reported them.
   *
   * Its own action (not prose appended to the bubble): the change card is a
   * structured surface, and a reloaded transcript must rebuild it from the
   * same rows rather than re-reading a formatted line.
   */
  | { type: 'file-edits'; sessionId: string; files: FileChange[] }
  | { type: 'thinking-append'; sessionId: string; text: string }
  | { type: 'thinking-finish'; sessionId: string }
  | { type: 'replace-messages'; sessionId: string; messages: Session['messages'] }
  /**
   * A page from `/sessions/history`. `prepend` loads older blocks above the
   * transcript; otherwise it replaces the loaded tail (initial open).
   */
  | {
      type: 'history-page'
      sessionId: string
      messages: Session['messages']
      start: number
      hasMore: boolean
      prepend: boolean
    }
  | { type: 'hydrate'; projects: Project[]; sessions: Session[]; activeSessionId: string }
  | { type: 'rebase-session-id'; fromId: string; toId: string }
  | { type: 'slot'; sessionId: string; slot: Slot | null }
  | { type: 'settle-slot'; sessionId: string; reason?: string }
  | { type: 'stream'; sessionId: string; text: string; fading: boolean }
  | { type: 'tool'; sessionId: string; tool: ToolCard }
  | { type: 'tool-done'; sessionId: string; id: string }
  | {
      type: 'tool-result'
      sessionId: string
      id: string
      /**
       * The tool that ran. Needed when its `run` card never landed (a late
       * joiner loaded the transcript after the call started): the reducer opens
       * the finished card instead of dropping the result.
       */
      name?: string
      result: string
      status?: 'done' | 'error'
      description?: string
      args?: string
      /** Hook reports ride the finishing block, not the run block. */
      hooks?: ToolHookReport[]
      /** Executor wall time, known only once the call finishes. */
      durationMs?: number
      /** The patch an apply-patch call ran; upgrades a console card to diff. */
      diff?: string
      diffTruncated?: boolean
      /** The background task the call was detached into, when one exists. */
      taskId?: string
    }
  | { type: 'active-surface'; sessionId: string; surface: Surface }
  | { type: 'run-phase'; phase: string | null; sessionId?: string }
  /** Append one status-trail step for a conversation (deduped by the reducer). */
  | { type: 'run-trail-push'; sessionId: string; label: string; callId?: string }
  /**
   * Close the in-flight step a finished tool block opened. `durationMs` is the
   * kernel's own measurement and wins over the client-side clock.
   */
  | { type: 'run-trail-settle'; sessionId: string; callId?: string; durationMs?: number }
  /** Authoritative whole-run wall-clock from the host's `run_timing`. */
  | { type: 'run-timing'; sessionId: string; elapsedMs: number; endedAt?: number }
  /** How the run ended; `error` must not be overwritten by the later `done`. */
  | { type: 'run-outcome'; sessionId: string; outcome: RunOutcome }
  /** Upsert a structured notice into the conversation's newest assistant turn. */
  | { type: 'notice-upsert'; sessionId: string; notice: TuiNotice }
  | { type: 'usage-metrics'; sessionId: string; ctxUsed?: number; ctxCap?: number }
  | { type: 'context-stats'; sessionId: string; stats: Omit<ContextStats, 'updatedAt'> }
