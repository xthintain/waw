import type { ToolHookReport, TuiCompactionSummary, TuiNotice } from '@waw/shared-types'
import type { BackgroundSelection, Scrim } from './plugin/types'

export type Mode = 'standard' | 'focus'

export type DialogKind =
  | 'open'
  | 'create'
  /** Create an engineering-tree project (`.bdynd` + Git + netdisk sync). */
  | 'tree'
  | 'settings'
  | 'model'
  | 'remote'
  /** The slash-command list; `/help` opens this instead of writing into chat. */
  | 'help'
  /** Project timeline: capture the current files + conversation. */
  | 'snapshot'
  /** Project timeline: replace the working tree with an older node. */
  | 'restore'
  | null

export type { BackgroundSelection, Scrim }

/**
 * The focus-mode stage's built-in panes: project architecture overview (resting
 * home), code changes (from an apply-patch call), console (every tool call),
 * and the task panel (workflow runs + scheduled tasks).
 */
export type BuiltinSurface = 'overview' | 'diff' | 'console' | 'tasks'

/**
 * A stage tab contributed by a plugin (`plugin:<pluginId>:<surfaceId>`).
 * Only `activeSurface` may hold one: auto-focus rules know nothing about
 * plugin panes, so they are never picked for the user.
 */
export type PluginSurface = `plugin:${string}`

export type Surface = BuiltinSurface | PluginSurface

export function isPluginSurface(value: string): value is PluginSurface {
  return value.startsWith('plugin:')
}

export type Project = {
  id: string
  name: string
  kind: 'local' | 'remote' | 'tree'
  location: string
  pinned: boolean
  archived: boolean
  createdAt: number
}

export type ToolCard = {
  id: string
  name: string
  description: string
  status: 'running' | 'done' | 'error'
  args: string
  result: string
  /**
   * The patch this call runs, when it is an apply-patch call (host-side,
   * truncated at 64 KiB). Its presence is what makes the code-changes pane
   * available; `args` is only a 120-char note and cannot reconstruct it.
   */
  diff?: string
  /** `diff` is a truncated prefix of a larger patch. */
  diffTruncated?: boolean
  /** Executor wall time, as the kernel measured it (finished blocks only). */
  durationMs?: number
  /** Client wall-clock start time for live running tool cards (absent on history replays). */
  startedAt?: number
  /**
   * Post-tool hook reports (SyntaxGuard / LineCountGuard). The desktop is the
   * only surface of the TUI kernel, so the chips here are that kernel's
   * equivalent of the web agent's `result.hooks` row on a tool card.
   */
  hooks?: ToolHookReport[]
  /**
   * The reasoning beat that led to this call: the model's thinking since the
   * previous tool call. The two-beat card shows this or the call, never both
   * at once; parallel calls share one beat, a round without reasoning has none.
   */
  thinking?: string
  /** Wall-clock length of that beat, when the live stream saw its first delta. */
  thinkingMs?: number
  /**
   * The background task this call was detached into once its foreground budget
   * ran out. The card follows the task store by this id, so it shows "running"
   * after the turn ended and flips to the real result when the task settles.
   */
  taskId?: string
}

/** 对齐 web AssistantThinkingBlock */
export type ThinkingPart = {
  id: string
  text: string
  status: 'streaming' | 'done'
  startedAt: number
  finishedAt?: number
}

export type MessageAttachment = {
  /** Host attachment id while pending; empty for history (user blocks keep names only). */
  id: string
  name: string
  size: number
  contentType: string
  /** Local object URL for an image preview while the turn is pending. */
  previewUrl?: string
}

/**
 * One file a run wrote, as the transcript's change card draws it.
 *
 * The host's edit ledger is the source: `added`/`removed` are counted at write
 * time, not re-derived from a patch (a shell redirect has no patch to parse).
 */
export type FileChange = {
  /** Workspace-relative when possible. */
  path: string
  added: number
  removed: number
  /**
   * Written, but the line delta is not known (remote workspace, shell
   * redirect). `added`/`removed` are placeholders, never a real +0 −0.
   */
  unknown?: boolean
}

/** Structured compaction card rendered inline in the assistant transcript. */
export type CompactionCardData = TuiCompactionSummary & {
  id: string
  /** Optional raw fallback text (e.g. legacy warning prose). */
  text?: string
}

/**
 * 助手回合的时间线：正文、工具卡、上下文压缩卡与文件改动卡按到达顺序排列。
 *
 * 工具卡数据只存一份在 `ChatMessage.tools`，这里只记 id；压缩卡数据存在
 * `ChatMessage.compactions`；`changes` 是文件改动卡的落点。没有这条时间线的
 * 旧消息按「工具 → 压缩 → 改动 → 正文」的固定顺序渲染。
 */
export type MessageSegment =
  | { kind: 'text'; text: string }
  | { kind: 'tool'; id: string }
  | { kind: 'compaction'; id: string }
  | { kind: 'changes' }
  | { kind: 'notice'; id: string }

export type ChatMessage = {
  id: string
  role: 'user' | 'assistant'
  text: string
  tools: ToolCard[]
  /** 结构化思考块（勿塞进 markdown 引用） */
  thinking: ThinkingPart[]
  /**
   * 正文 / 工具 / 压缩 / 改动的到达顺序。`text` 始终等于所有 text 段拼接，摘要、
   * 复制与 token 估算仍读 `text`；新增正文写入必须走
   * `lib/message-segments.ts` 的 helper，否则时间线会漂移。
   */
  segments?: MessageSegment[]
  /** Structured context-compaction cards recorded in this turn. */
  compactions?: CompactionCardData[]
  /** Structured notices (retry/error/hint) upserted by key; never part of `text`. */
  notices?: TuiNotice[]
  /** Files this turn wrote. Drawn as a change card, never as prose. */
  changes?: FileChange[]
  /** Sent files, as the web agent's user bubble shows them. */
  attachments?: MessageAttachment[]
}

export type Slot = {
  key: string
  kind: 'task' | 'tool'
  title: string
  description: string
  running: boolean
}

export type Step =
  | { type: 'user'; text: string }
  | { type: 'task'; text: string }
  | { type: 'body'; text: string }
  | {
      type: 'tool'
      name: string
      description: string
      args: string
      result: string
      /** Demo only: a real patch so the code-changes pane has something true to draw. */
      diff?: string
      diffTruncated?: boolean
      /** Demo only: the reasoning beat the two-beat card shows beside the call. */
      thinking?: string
      /** Demo only: replay the call as failed, so error cards can be checked. */
      status?: 'done' | 'error'
    }

export type Session = {
  id: string
  projectId: string
  title: string
  createdAt: number
  updatedAt: number
  pinned: boolean
  archived: boolean
  messages: ChatMessage[]
  /** false = 仅元数据（来自 meta.sqlite）；点开后再从 JSONL resume 正文 */
  bodyLoaded: boolean
  /**
   * Desktop hub model bound to this conversation (`DesktopModel.id`).
   * null = follow the global selection (legacy sessions). Choosing a model in
   * the composer writes it here so switching conversations does not retarget
   * the others.
   */
  modelId: string | null
  /**
   * Last finished run's average generation speed (tok/s).
   * Persisted in meta.sqlite; cleared when the session/project is deleted.
   */
  avgTokPerSec: number | null
  slot: Slot | null
  streamText: string
  streamFading: boolean
  /** Panes the transcript can fill; plugin surfaces are not part of this. */
  readySurfaces: BuiltinSurface[]
  /** Includes plugin stage tabs the user picked by hand. */
  activeSurface: Surface | null
  /**
   * The user picked a tab by hand. Auto-focus stops after that: a new pane may
   * still become ready, but it no longer steals the stage from under them.
   */
  surfacePinned: boolean
  draft: string
}

export type CompactionReceipt = {
  seq: number
  beforeTokens: number
  afterTokens: number
  savedTokens: number
  reason?: string
  at: number
}

/** Authoritative context accounting, mirrored from the TUI host's context_stats. */
export type ContextStats = {
  /** Monotonic per-session sequence number from the host. */
  seq?: number
  usedTokens: number
  limitTokens: number
  thresholdTokens: number
  compressed: boolean
  compressing?: boolean
  /** 对话正停在这一步等压缩完成（显式阻塞压缩期间为 true）。 */
  blocking?: boolean
  phase?: 'idle' | 'compacting' | 'done'
  beforeTokens?: number
  savedTokens?: number
  reason?: string
  enabled?: boolean
  /** The host's endpoint reported the count instead of estimating it. */
  measured?: boolean
  /** What the request carried before the transcript, split for the tooltip. */
  promptTokens?: number
  toolTokens?: number
  historyTokens?: number
  /** Latest completed compaction receipt preserved across subsequent run frames. */
  lastCompact?: CompactionReceipt
  updatedAt: number
}

/** 聊天页右上角：上下文占用与本轮平均生成速度。 */
export type UsageMeter = {
  /** 本轮开始时宿主上报的上下文 token；0 表示还没有上报。 */
  ctxUsed: number
  /** 宿主上报的窗口上限；0 表示改用当前模型的 contextTokens。 */
  ctxCap: number
  /** 本轮已生成的字符（正文 + 思考；不含工具等待间隙）。 */
  outChars: number
  /** 本轮已生成的 token 估算（CJK 按 1 字/token，其余按 4 字符/token）。 */
  outTokens: number
  /** Accumulated ms spent in active generation bursts only. */
  genActiveMs: number
  /** Timestamp of the last counted output chunk; null before first chunk. */
  lastChunkAt: number | null
  /** Legacy-host fallbacks; context_stats wins when present. */
  thresholdTokens?: number
  compressed?: boolean
  compressing?: boolean
}

/**
 * How the last run ended, for the status line that replaces the live clock.
 *
 * The web agent keeps this per conversation in its live-runs store
 * (`done` / `interrupted`); a failure arrives as a separate `error` event and is
 * remembered here as `error` so it cannot be downgraded by the `run_ended` that
 * follows it.
 */
export type RunOutcome = 'done' | 'error' | 'interrupted'

export type LastRunSummary = {
  sessionId: string
  outcome: RunOutcome
  /** Wall-clock for the whole run, from the host's `run_timing`. */
  elapsedMs: number | null
}

export type RunMetaEntry = {
  elapsedMs: number | null
  endedAt: number
}

/**
 * Where the loaded transcript starts in the host's JSONL, so the desktop can
 * ask for the page before it ("载入更早") the way the web agent paginates a
 * long conversation instead of rendering every stored block at once.
 */
export type HistoryCursor = {
  start: number
  hasMore: boolean
}

export type AppState = {
  mode: Mode
  dialog: DialogKind
  /** Section the settings dialog opens on (`/tools`, `/plugins`, …). */
  settingsSection?: string
  /** The right-side task dock (standard mode). */
  sidePaneOpen: boolean
  /**
   * Conversations whose owner closed the dock by hand.
   *
   * A progress block (`ui::report`) opens the dock on its own the first time it
   * arrives — otherwise the model writes progress nobody can see. Closings are
   * remembered per conversation so that courtesy never turns into a pane that
   * keeps reopening after the reader pushed it away.
   */
  sidePaneDismissed: string[]
  /**
   * Conversations whose progress block arrived while they were off screen.
   *
   * The host's connect-time snapshot often lands before the sidebar knows
   * which conversation it holds, so a reveal is parked here and applied when
   * that conversation comes on screen — never by popping a pane over another.
   */
  reportRevealPending: string[]
  palette: boolean
  background: BackgroundSelection | null
  projects: Project[]
  sessions: Session[]
  activeSessionId: string
  /** Per-session context accounting; survives session switches. */
  contextBySession: Record<string, ContextStats>
  /**
   * Per-session live run meter. The host runs one conversation at a time, so
   * only the run owner's entry advances — switching away must not move another
   * conversation's tok/s, generated chars or context count into view.
   */
  usageBySession: Record<string, UsageMeter>
  /**
   * Files staged in each conversation's composer. Kept per session like the
   * draft, so switching chats never carries another conversation's uploads.
   */
  attachmentsBySession: Record<string, MessageAttachment[]>
  /** Backwards-pagination cursor for each conversation's loaded transcript. */
  historyBySession: Record<string, HistoryCursor>
  running: boolean
  /** Which conversation owns the current run (the host runs one at a time). */
  runningSessionId: string | null
  /** 本轮运行阶段文案（TUI open 块 / 工具中），对齐 web 状态感 */
  runPhase: string | null
  runStartedAt: number | null
  /**
   * Per-conversation run state.
   *
   * The host runs each conversation independently (its `feed.run` keys on
   * `sessionId`), so a shell that models "one run at a time" loses a second
   * conversation's progress and refuses to send while someone else runs. The
   * fields above stay as a compatibility view of the ACTIVE conversation;
   * this map is the authority for "is THIS chat running, since when, at what
   * phase".
   */
  runsBySession: Record<string, SessionRunState>
  /**
   * Per-conversation status trail (thinking / tool / confirmation steps).
   *
   * It lives in state, not in the status component, so switching chats restores
   * what the run actually did. A fresh run in that conversation clears it.
   */
  runTrailBySession: Record<string, RunTrailStep[]>
  /** Outcome of the most recent run; the status line renders it once idle. */
  lastRun: LastRunSummary | null
  /** Per-session last finished run duration & end timestamp for footer display. */
  lastRunMetaBySession?: Record<string, RunMetaEntry>
}

/** One conversation's live run: absent means idle. */
export type SessionRunState = {
  startedAt: number
  phase: string | null
}

/** One step in a conversation's run trail; body text is never a step. */
export type RunTrailStep = {
  id: string
  label: string
  /**
   * When the step began — the tool's run block arrived. Phase steps have no
   * clock: their work is the model's next turn, not a timer of their own.
   */
  startedAt?: number
  /** When the step settled; absent while it is still in flight. */
  endedAt?: number
  /**
   * The tool's own measured wall time (the finished block's `durationMs`).
   * Preferred over `endedAt - startedAt`, which a replayed transcript collapses
   * to almost nothing because both blocks arrive in the same tick.
   */
  durationMs?: number
  /** Pairs a tool step with its call, so a replay cannot append it twice. */
  callId?: string
}
