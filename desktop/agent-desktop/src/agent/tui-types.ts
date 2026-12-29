/** Subset of TUI AgentEvent / StreamBlock shapes the desktop mapper needs. */

import type {
  HitlOption,
  ToolHookReport,
  TuiAttachmentMeta,
  TuiCompactionSummary,
  TuiFileEdit,
  TuiNotice,
  TuiPresentRequest,
  TuiReport,
  TuiTaskSummary,
  TuiToolStatus,
} from '@waw/shared-types'
import type { ParallelResultBlock, ParallelTask } from './parallel-types'

// 逐字一致的宿主类型收在 `@waw/shared-types` 的 tui-wire 里；这里 re-export，
// 组件继续从 `./tui-types` 取（导入路径不变）。
export type {
  TuiAttachmentMeta,
  TuiCompactionSummary,
  TuiFileEdit,
  TuiNotice,
  TuiNoticeData,
  TuiNoticeKind,
  TuiNoticeSeverity,
  TuiPresentItem,
  TuiPresentRequest,
  TuiReport,
  TuiReportArtifact,
  TuiReportFact,
  TuiReportStatus,
  TuiReportStep,
  TuiReportStepState,
  TuiTaskOutput,
  TuiTaskStatus,
  TuiTaskSummary,
  TuiTaskWakeState,
  TuiToolStatus,
} from '@waw/shared-types'

export type TuiStoredAttachment = {
  /** SHA-256 hex — the host's content-addressed id. */
  id: string
  filename: string
  contentType: string
  size: number
  createdAt?: number
}

export type TuiStreamBlock =
  | { kind: 'user'; text: string; attachments?: TuiAttachmentMeta[] }
  | { kind: 'open'; label: string }
  | { kind: 'thinking'; text: string; ms?: number }
  | { kind: 'text'; text: string }
  | {
      kind: 'tool'
      name: string
      status: TuiToolStatus
      durationMs?: number
      note?: string
      intent?: string
      output?: string
      /** Pairs the call with its result run/HITL, as the web agent does. */
      callId?: string
      /** SyntaxGuard / LineCountGuard reports, on the finished block only. */
      hooks?: ToolHookReport[]
      /** The model turn's reasoning behind this call (the card's "think" beat). */
      thinking?: string
      /** Wall span of that reasoning, stamped by the kernel's run loop. */
      thinkingMs?: number
      /** The patch an apply-patch call runs (≤ 64 KiB, host-truncated). */
      diff?: string
      /** `diff` is a truncated prefix of a larger patch. */
      diffTruncated?: boolean
      /**
       * The background task this call was detached into, when the foreground
       * budget expired. Stamped by the kernel on the run block and repeated on
       * the finished one, so the card can find its live row in the task store.
       */
      taskId?: string
    }
  | { kind: 'close'; label?: string; live?: boolean }
  | {
      kind: 'meta'
      text: string
      err?: boolean
      metaKind?: 'compaction' | 'file-edits' | 'notice'
      /**
       * The run's written files when this note is the edit tally. Structured
       * clients draw a change card from this; `text` is the CLI's list.
       */
      files?: TuiFileEdit[]
      /** Structured compaction summary for desktop's CompactionCard UI. */
      compaction?: TuiCompactionSummary
      /** Structured notice when `metaKind === 'notice'`; `text` stays for CLI. */
      notice?: TuiNotice
    }
  /** A merged parallel child's result; persisted in the parent, UI-only. */
  | ParallelResultBlock

/**
 * A block on the wire.
 *
 * The host persists blocks in a per-session file, so the stored block is
 * anonymous and the frame carries the conversation; a live `ui::report` update
 * stamps the block itself. Both shapes arrive here.
 */
export type TuiStoredReport = Omit<TuiReport, 'sessionId'> & { sessionId?: string }

/**
 * The clickable next steps offered at the end of the last turn (`ui::suggest`).
 *
 * A suggestion replaces the previous one per conversation; `sessionId` is the
 * storage key the host stamps, and `updatedAt` lets a late snapshot lose to a
 * live frame instead of flickering the other way.
 */
export type TuiSuggestion = {
  sessionId?: string
  prompt?: string
  options: HitlOption[]
  updatedAt: number
}

export type TuiContextStats = {
  /** Monotonic per-session sequence number unifying stats and compaction. */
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
  enabled?: boolean
  reason?: string
  /** The endpoint reported the count (provider usage), not an estimate. */
  measured?: boolean
  /** The estimate that accompanied a measured count, for calibration. */
  estimatedTokens?: number
  /** Prompt / tool-schema / history split, when the host reports it. */
  promptTokens?: number
  toolTokens?: number
  historyTokens?: number
}

/**
 * Which conversation/run the event belongs to. The host stamps the id captured
 * at run start plus a per-run requestId, so a background run cannot write into
 * the session the user just switched to (same binding the web agent uses).
 */
/**
 * One gallery card, mirroring the TUI/web `ui::present` contract.
 *
 * `path` is a workspace file the host serves for the lifetime of the request
 * (`GET /present/:hitlId/:itemId`); `url`/`dataUrl` are used as-is.
 * 形状见 `@waw/shared-types` 的 `TuiPresentItem`（上面已 re-export）。
 */
export type TuiAgentEvent = { sessionId?: string; requestId?: string } & (
  | { type: 'block'; block: TuiStreamBlock }
  | { type: 'state'; state: 'idle' | 'run' | 'done' | 'err' }
  | { type: 'metrics'; metrics: Record<string, unknown> }
  | ({ type: 'context_stats' } & TuiContextStats)
  /*
   * The lifecycle/state half of the web agent's `AgentStreamEvent`. The TUI
   * emits the same names so a mapper can be written once; only the transport
   * differs (SSE there, WebSocket here). Events this shell does not render yet
   * are still typed, so the wire shape cannot silently drift.
   */
  | { type: 'session_updated'; title: string }
  | {
      type: 'run_started'
      startedAt: string
      model?: string
      effort?: string
      limitTokens?: number
      thresholdTokens?: number
    }
  | { type: 'run_timing'; elapsedMs: number; endedAt?: string }
  | { type: 'run_ended'; outcome: 'done' | 'interrupted' }
  | {
      type: 'interrupted'
      reason: 'user_interrupt' | 'client_abort' | 'regenerate' | 'disconnect'
    }
  | { type: 'error'; message: string }
  | { type: 'queued'; seq: number; text: string }
  | { type: 'goal_updated'; goal: unknown }
  | { type: 'plan_updated'; plan: unknown }
  /**
   * The design tree changed (built-in `cmd::design::*`). The whole tree is
   * carried; the host also sends one per session on connect.
   */
  | { type: 'design_tree_updated'; tree: unknown }
  /**
   * One report block changed (built-in `ui::report`). The host also sends one
   * per existing block when `/events` connects, so a late client is complete.
   */
  | {
      type: 'report_updated'
      /** Frame-level conversation id; the block may be anonymous (see `TuiStoredReport`). */
      sessionId?: string
      report: TuiStoredReport
    }
  /**
   * The end-of-turn choices changed (built-in `ui::suggest`); null clears them
   * when a new turn starts. The host also sends the persisted one on connect.
   */
  | { type: 'suggestions'; suggestion: TuiSuggestion | null }
  | { type: 'goal_iteration'; iteration: number }
  | { type: 'plugins_updated'; ts: number; reason?: string }
  /**
   * A node-tree tool wrote the timeline. `root` is the project it landed in;
   * the workbench refetches the list rather than guessing what changed.
   */
  | {
      type: 'tree_changed'
      root: string
      nodeId?: string
      /** `git`: a commit appeared in the project's real history (watcher sync). */
      reason: 'snapshot' | 'checkout' | 'merge' | 'increment' | 'git'
    }
  | {
      type: 'workflow_run_updated'
      runId: string
      status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'
    }
  /*
   * A background task's row changed. The host also sends one per existing task
   * when `/events` connects, so a client that opens late still sees running
   * work. This is the live source for the task strip and the tool card's chip.
   */
  | { type: 'task_updated'; task: TuiTaskSummary }
  /**
   * A settled task's notice joined the conversation as model input.
   *
   * The desktop echoes the messages *it* sends, so this one has no local copy:
   * without it the transcript would jump from the tool card straight to an
   * answer to something the reader never saw.
   */
  | { type: 'task_notice'; text: string }
  /**
   * A parallel child appeared, changed, merged or was removed.
   *
   * Addressed to the parent (`sessionId = parentId`): the child's own blocks
   * still carry the child id, so its transcript streams separately from the
   * main conversation.
   */
  | { type: 'parallel_started'; task: ParallelTask }
  | { type: 'parallel_updated'; task: ParallelTask }
  | { type: 'parallel_merged'; parentId: string; childId: string; block: TuiStreamBlock }
  | { type: 'parallel_removed'; parentId: string; childId: string }
  | {
      type: 'hitl'
      id: string
      prompt: string
      suggest?: string
      /** ask_human 的候选答案；界面固定追加「Other / 自定义」。 */
      options?: HitlOption[]
      callId?: string
      kind?: 'shell_approval' | 'tool_approval' | 'ask_human' | 'present'
      shell?: { command: string; matchedRule: string }
      /** `kind: 'present'`: the gallery to draw instead of a text prompt. */
      present?: TuiPresentRequest
    }
  | { type: 'hitlDone'; id: string }
  | { type: 'hitl_resolved'; id: string; callId?: string }
  | { type: 'pluginMount'; request: unknown }
  | { type: 'pluginStatus'; uiId: string; lifecycle: string }
  | { type: 'pluginUnmount'; uiId: string }
  | { type: 'pluginServers'; servers: unknown[] }
  /**
   * Liveness/ping frame. `gap` means the requested cursor was older than the
   * ring's oldest frame, so the replay is not continuous with what the page
   * already applied. `cursor` is the sequence to resume from. `bootstrap`
   * brackets the first screen the host sends on a new connection: `start`
   * precedes metrics/plan/goal/tasks snapshots, `done` follows them, so the
   * client never has to guess whether the snapshot is complete.
   */
  | {
      type: 'host'
      state: string
      instance?: string
      gap?: boolean
      oldest?: number
      cursor?: number
      bootstrap?: 'start' | 'done'
    }
  /**
   * The host process this client was talking to is gone.
   *
   * Emitted by the bridge (not the host) when `/health` or the `host` ping
   * reports a different instance. The dead process never sent `run_ended`
   * for the turns it owned, so the store must drop those run states itself.
   */
  | { type: 'host_restarted'; previous?: string }
  /** Synthesised by the bridge when the host reports a replay gap. */
  | { type: 'stream_gap' }
)

/**
 * A host-pushed health value for one SSH workspace's remote agent.
 *
 * Deliberately outside `TuiAgentEvent`: it is derived state, not conversation
 * state, so it is not buffered or replayed. The sidebar validates it at the
 * parser (`sidebar/remote-status-core.ts`) instead of trusting the wire.
 */
export type TuiRemoteAgentEvent = {
  type: 'remote_agent'
  location: string
  state: 'ok' | 'error'
  error?: string
  at: number
}

export type TuiModuleRow = {
  id: string
  summary?: string
  required?: boolean
  enabled?: boolean
  needs?: string[]
}

export type TuiModulesView = {
  via: string
  reason: string
  modules: TuiModuleRow[]
  groups: Array<{ id: string; summary: string; members: string[] }>
}

export type TuiServerRow = {
  id: string
  name: string
  transport: string
  state: string
  toolCount: number
  pids: number[]
  enabled: boolean
  origin: string
  error?: string
  /** `'skill'` for an installed skill book (`transport: 'file'`). */
  kind?: 'skill'
  description?: string
  source?: TuiSkillSource
  ref?: string
  /** Number of files the book carries. */
  files?: number
}

export type TuiSkillSource = 'github' | 'clawhub' | 'builtin'

/** What the market can search and install: a builtin book is never either. */
export type TuiMarketSource = 'github' | 'clawhub'

/** One shipped skill book, as `GET /skills/builtin` lists it. */
export type TuiBuiltinSkillRow = {
  id: string
  name: string
  description?: string
  descriptionDefault?: string
  edited: boolean
  enabled: boolean
  files: string[]
  bytes: number
  metaWarning: boolean
  baseChanged: boolean
}

/** The full document, for the editor. `baseText` is the shipped version. */
export type TuiBuiltinSkillDetail = TuiBuiltinSkillRow & {
  text: string
  baseText: string
  mtimeMs: number
}

export type TuiSkillMarketHit = {
  source: TuiMarketSource
  /** What install accepts: `owner/repo[/subdir][@ref]` or `owner/slug`. */
  installRef: string
  name: string
  description?: string
  version?: string
  stars?: number
  url?: string
  meta?: Record<string, string | number | boolean>
}

export type TuiSkillMarketResult = {
  query: string
  hits: TuiSkillMarketHit[]
  errors?: Array<{ source: TuiMarketSource; message: string }>
  rateLimited?: boolean
}

export type TuiSkillPreviewBase = {
  name: string
  description?: string
  version?: string
  files: string[]
  skillMd?: string
}

export type TuiGithubSkillPreview = TuiSkillPreviewBase & {
  fullName: string
  defaultBranch: string
  stars: number
  license?: string
  language?: string
  readme?: string
  skillCandidates: Array<{ dir: string; skillMd: string; name?: string; description?: string }>
  subdirs: Array<{ dir: string; hasSkills: boolean; hasSkillMd?: boolean }>
}

export type TuiClawhubSkillPreview = TuiSkillPreviewBase & {
  owner: string
  slug: string
  installRef: string
  url: string
  publishedAt?: string
  downloads?: number
  stars?: number
  suspicious?: boolean
}

export type TuiSkillPreview = TuiGithubSkillPreview | TuiClawhubSkillPreview

export type TuiSkillResolveRequest =
  | { source: 'github'; ref: string; version?: string; subdir?: string }
  | { source: 'clawhub'; ref: string; version?: string }

export type TuiSkillResolveResult = {
  source: TuiMarketSource
  ref: string
  installRef: string
  subdir?: string
  preview: TuiSkillPreview
}

export type TuiSkillInstallResult = {
  ok: true
  id: string
  name: string
  kind: 'skill'
  status: string
  installPath: string
  source: TuiMarketSource
  ref: string
  version?: string
  files: string[]
  description?: string
}

export type TuiToolEntry = {
  kind: string
  name: string
  desc: string
  state: string
  /** The effective usage note (host `/tools`), absent when the tool has none. */
  usage?: string
  /**
   * The definition's own note, present only when `usage` is the user's edit —
   * this is what 「恢复默认」 puts back.
   */
  usageDefault?: string
  /** True when the note comes from `<configDir>/tool-guidance.json`. */
  overridden?: boolean
  /** `builtin` / `plugin` / `mcp` / `skill`, when the definition declared one. */
  source?: string
}

export type TuiSessionMeta = {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  workspaceRoot: string
  projectId?: string
  pinned?: boolean
  archived?: boolean
  /** Last finished run average generation speed (tok/s). */
  avgTokPerSec?: number | null
}

/**
 * One checkpoint of a project: the files at that moment plus the conversation
 * they were captured with (the host keeps the pairing).
 *
 * `kind: 'git'` marks a pointer node mirrored from the project's real Git
 * history (one per commit). It opens in a worktree; `restorable` stays false
 * because in-place restore only supports snapshot manifests.
 */
export type TuiTimelineNode = {
  id: string
  parentId?: string
  branch: string
  seq: number
  message: string
  timeMs: number
  kind: 'native' | 'git'
  restorable: boolean
  /** The conversation this node owns; null until one is bound to it. */
  sessionId: string | null
  /** The real Git commit the node was taken at, when the worktree was clean. */
  gitSha?: string
  /** Parent node on a DIFFERENT branch: this node starts a line of its own. */
  forkedFrom?: { id: string; branch: string }
  /** Extra parents of a merge node; the primary parent stays in `parentId`. */
  mergeSources?: string[]
}

/** One path in a node diff or a merge preview. */
export type TuiTreeChangeFile = {
  path: string
  status: 'added' | 'modified' | 'deleted' | 'conflict'
  additions?: number
  deletions?: number
  /** Why the path could not be merged automatically. */
  conflict?: 'content' | 'binary' | 'delete_modify'
}

export type TuiTreeStatus = {
  ok: boolean
  available?: boolean
  message?: string
  root: string
  head: string
  branch: string
  nodes: number
  nativeNodes: number
  branches: Array<{ branch: string; nodes: number; tip: string }>
}

export type TuiTreeManifest = {
  ok: boolean
  available?: boolean
  /** Failure text; a successful node's own message is below. */
  error?: string
  message?: string
  commitId: string
  manifestOid: string
  files: Array<{ path: string; oid: string; sha256: string; size: number; mode?: number }>
  totalBytes: number
}

export type TuiTreeFile = {
  ok: boolean
  available?: boolean
  message?: string
  commitId: string
  path: string
  oid: string
  size: number
  binary?: boolean
  truncated?: boolean
  text?: string
}

export type TuiTreeDiff = {
  ok: boolean
  available?: boolean
  message?: string
  from: string
  to: string
  files: TuiTreeChangeFile[]
  additions: number
  deletions: number
  added: number
  modified: number
  deleted: number
}

export type TuiTreeMergePlan = {
  ok: boolean
  available?: boolean
  message?: string
  ours: string
  theirs: string
  baseId?: string
  relation: 'same' | 'fast_forward' | 'contained' | 'diverged' | 'unrelated'
  files: TuiTreeChangeFile[]
  conflicts: number
  additions: number
  deletions: number
}

export type TuiTreeMergeApply = {
  ok: boolean
  available?: boolean
  message?: string
  root?: string
  applied: boolean
  commitId?: string
  parentId?: string
  branch?: string
  seq?: number
  relation?: TuiTreeMergePlan['relation']
  conflicts?: number
  conflictPaths?: string[]
  filesChanged?: number
  markers?: boolean
}

export type TuiTreeIncrement = {
  ok: boolean
  available?: boolean
  message?: string
  root?: string
  imported: number
  branch: string
  head?: string
  nodes?: TuiTimelineNode[]
}

/** The host's answer to every timeline call: the list travels back with it. */
export type TuiTimelineList = {
  ok: boolean
  available: boolean
  message?: string
  root?: string
  nodes?: TuiTimelineNode[]
  checkoutId?: string
  recovered?: 'none' | 'finalized' | 'rolled_back'
}

export type TuiTimelineSnapshot = TuiTimelineList & {
  sessionId?: string
  commitId?: string
  forked?: boolean
}

export type TuiTimelineRestore = TuiTimelineList & {
  sessionId?: string
  commitId?: string
  foreignConversation?: boolean
  emptyConversation?: boolean
}

export type TuiNetdiskToken = {
  present: boolean
  valid: boolean
  /** RFC3339, or '' when the source cannot say (an env token). */
  expiresAt: string
  source: 'env' | 'temporary' | 'file' | 'none'
}

/** The local half of a project's remote identity (`.bdynd/config.json`). */
export type TuiNetdiskProject = {
  projectId: string
  name: string
  bound: boolean
}

/** The project half of the status: what the pending queue and remote path are. */
export type TuiNetdiskSync = {
  appRoot: string
  userVisibleRoot: string
  remoteRoot: string
  tokenValid: boolean
  expiresAt: string
  hasApp: boolean
  exception: boolean
  reason: string
  pending: number
  waitMessage?: string
  /** Local binding only; the status read never touches the network. */
  project?: TuiNetdiskProject
  /** Why the last upload attempt failed, and when it will be retried. */
  syncDiagnostic?: Record<string, unknown>
  syncAttempt?: number
  syncNextRetryMs?: number
  syncCommitId?: string
}

export type TuiNetdiskStatus = {
  ok: boolean
  available: boolean
  message?: string
  hasApp: boolean
  appSource: 'env' | 'file' | 'missing'
  /** Masked tails from the host; the values never leave the machine. */
  appKeyHint: string
  secretKeyHint: string
  token: TuiNetdiskToken
  /** True when no local project is selected (or its directory is refused). */
  needsProject: boolean
  note?: string
  sync?: TuiNetdiskSync
}

export type TuiNetdiskDevice = {
  ok: boolean
  available?: boolean
  message?: string
  deviceCode?: string
  userCode?: string
  verificationUrl?: string
  /** Baidu-hosted QR image URL; may be empty. */
  qrcodeUrl?: string
  expiresIn?: number
  interval?: number
}

export type TuiNetdiskFlush = {
  synced: number
  pending: number
  remoteRoot: string
  state: string
}

export type TuiNetdiskPoll = {
  ok: boolean
  message?: string
  state?: 'pending' | 'slow_down' | 'expired' | 'denied' | 'done'
  flush?: TuiNetdiskFlush
  flushError?: string
}

/** One branch tip of a remote project, from `timelines/branches.json`. */
export type TuiNetdiskBranchTip = {
  ref: string
  branch: string
  tip?: string
  updatedAtMs?: number
  nodeCount: number
}

/** A project root under the app sandbox, as listed by `netdisk.projects`. */
export type TuiRemoteProject = {
  remoteRoot: string
  dirName: string
  name: string
  projectId?: string
  createdAtMs?: number
  defaultBranch?: string
  /** False for repositories written before project identities existed. */
  hasProjectFile: boolean
  branches: TuiNetdiskBranchTip[]
  /** The open local project already points at this remote. */
  bound: boolean
}

export type TuiNetdiskProjectsReply = {
  ok: boolean
  available: boolean
  message?: string
  repos: TuiRemoteProject[]
}

export type TuiNetdiskBindReply = {
  ok: boolean
  available?: boolean
  message?: string
  projectId: string
  name: string
  remoteRoot: string
  created: boolean
  adopted: boolean
  branches: TuiNetdiskBranchTip[]
}

/**
 * What a pull did per branch. `diverged` never moves the local branch: the
 * remote tip is imported under `keptAs` (`pull/<branch>-<hash8>`) instead.
 */
export type TuiPullBranchAction = 'new' | 'fast_forward' | 'up_to_date' | 'diverged'

export type TuiPullBranch = {
  ref: string
  branch: string
  action: TuiPullBranchAction
  localTip?: string
  remoteTip?: string
  importedNodes: number
  keptAs?: string
}

export type TuiPullReport = {
  ok: boolean
  available?: boolean
  message?: string
  projectId?: string
  projectName?: string
  adopted?: boolean
  remoteRoot: string
  branches: TuiPullBranch[]
  nodesImported: number
  blocksDownloaded: number
  dryRun?: boolean
  warnings: string[]
}

export type TuiVerifyBranchState =
  'synced' | 'ahead' | 'behind' | 'diverged' | 'local_only' | 'remote_only'

export type TuiVerifyBranch = {
  ref: string
  localTip?: string
  remoteTip?: string
  state: TuiVerifyBranchState
  nodeCount?: number
}

export type TuiVerifyReport = {
  ok: boolean
  available?: boolean
  message?: string
  projectId?: string
  projectName?: string
  bound: boolean
  remoteRoot: string
  branches: TuiVerifyBranch[]
  synced: number
  ahead: number
  behind: number
  diverged: number
  localOnly: number
  remoteOnly: number
  pending: number
}

export type TuiProjectMeta = {
  id: string
  name: string
  kind: 'local' | 'remote' | 'tree'
  location: string
  pinned: boolean
  archived: boolean
  createdAt: number
}

/** `POST /tree/init`: create or resume an engineering tree at a project root. */
export type TuiTreeInit = {
  ok: boolean
  available?: boolean
  message?: string
  root?: string
  dir?: string
  origin?: string
  imported?: number
  backupOnce?: boolean
  backupManifestOid?: string
  /** A previous mount was found; Git history was not imported again. */
  alreadyMounted?: boolean
}

/**
 * `POST /tree/bootstrap`: idempotent init plus (when the timeline is empty) the
 * first snapshot and its conversation.
 *
 * A stage failure comes back as `ok:false` WITH `stage` set — the desktop does
 * not paint an error for it, it hands the diagnosis to the repair run.
 */
export type TuiTreeBootstrap = {
  ok: boolean
  available?: boolean
  message?: string
  root?: string
  initialized?: boolean
  alreadyMounted?: boolean
  origin?: string
  imported?: number
  nodeCount?: number
  /** This call took the first snapshot (the timeline had no native node). */
  firstSnapshot?: boolean
  nodeId?: string
  sessionId?: string
  /** A run was writing in this project: nothing was touched, ask again later. */
  skipped?: 'busy'
  stage?: 'resolve' | 'init' | 'list' | 'session' | 'snapshot'
}

/** One Git branch creation the hook recorded but the timeline does not show. */
export type TuiBranchInfo = {
  branch: string
  baseSha: string
  nodeId: string
  timeMs?: number
}

export type TuiBranchesPending = {
  ok: boolean
  available?: boolean
  message?: string
  root?: string
  pending?: TuiBranchInfo[]
  currentBranch?: string
}

/** A fork node the host created (with its conversation) for a new branch. */
export type TuiBranchFork = {
  nodeId: string
  branch: string
  parentId: string | null
  baseSha: string
  timeMs: number
  message: string
  sessionId: string
}

export type TuiBranchesConsumed = {
  ok: boolean
  available?: boolean
  message?: string
  root?: string
  forks?: TuiBranchFork[]
  currentBranch?: string
  /** Some conversation in this project is still running. */
  live?: boolean
  liveSessions?: string[]
}

/** `POST /tree/repair`: start the unattended diagnosis run for a failed bootstrap. */
export type TuiTreeRepair = {
  ok: boolean
  available?: boolean
  message?: string
  root?: string
  sessionId?: string
  started?: boolean
}

export type TuiLlmSnapshot = {
  model: string
  reasoning: string
  ctxCap: number
  contextTokens?: number
  /** Soft compaction threshold as a fraction of contextTokens. */
  compactThreshold?: number
  /** Wire of the provider currently in force. */
  wireFormat?: string
  activeProvider: string | null
  providers: Array<{
    id: string
    label?: string
    model?: string
    baseUrl: string
    wireFormat?: string
  }>
}

/**
 * A conversation's unfinished turn, as the host reports it on `/resume` and
 * `/run-state`.
 *
 * Mirrors `tui/src/feed/types.ts` `SessionRunView`: `live` says the host is
 * working on it right now (a run parked on a question counts — the loop is
 * waiting on the answer), while a stored `running` header left by a dead
 * process does not.
 */
export type TuiSessionRunState = {
  live: boolean
  status: 'running' | 'awaiting_hitl' | 'interrupted'
  requestId?: string
  hitl?: {
    id: string
    callId: string
    prompt: string
    kind?: 'shell_approval' | 'tool_approval' | 'ask_human' | 'present'
    shell?: { command: string; matchedRule: string }
    options?: HitlOption[]
    present?: TuiPresentRequest
  }
}

export type TuiCompactResult = {
  ok: boolean
  note?: string
  report?: unknown
  compaction?: TuiCompactionSummary
  reason?: 'busy' | 'disabled' | 'nothing' | 'pending' | 'error'
  compressing?: boolean
}

export type TuiApplyLlmPatch = {
  model?: string
  baseUrl?: string
  apiKey?: string
  wireFormat?: string
  provider?: string
  contextTokens?: number
  /** Fraction of contextTokens that triggers auto-compact (0–1). */
  compactThreshold?: number
  /** 模型上显式配的推理方言；`auto` = 宿主按 wire + host 推断。 */
  reasoningDialect?: string
  persist?: boolean
}

/**
 * What a single run talks to.
 *
 * The host's `/llm` push is process-wide state that any connected window can
 * move; a run that only names a model inherits whichever endpoint was pushed
 * last. Sending the endpoint with the run makes the request self-describing, so
 * the model in the composer is the model that answers.
 */
export type TuiRunTarget = {
  model?: string
  baseUrl?: string
  apiKey?: string
  wireFormat?: string
  reasoningEffort?: string
  /** 这次运行使用的推理方言；省略由宿主沿用进程 cfg。 */
  reasoningDialect?: string
}

export type TuiWorkflowRunStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'

/** One node of a run, as the host's progress snapshot reports it. */
export type TuiWorkflowNodeProgress = {
  id: string
  classType: string
  status: 'pending' | 'running' | 'completed' | 'failed' | 'skipped'
  startedAt?: string
  endedAt?: string
  error?: string
  /** Set for rows a node reports about its own work (AgentDag units). */
  parentId?: string
  label?: string
  role?: 'unit' | 'integration' | 'dynamic'
  attempts?: number
}

/**
 * The run summary the workflow module keeps in memory. `sandboxMode` is
 * `'in-process'` here: unlike web, a TUI run shares the host process, and the
 * UI says so instead of implying isolation it does not have.
 */
export type TuiWorkflowRun = {
  id: string
  sessionId: string
  templateId?: string
  /** Human-facing topic (explore); the task panel's title. */
  label?: string
  status: TuiWorkflowRunStatus
  sandboxMode: 'in-process'
  createdAt: string
  endedAt?: string
  error?: string
  outputs?: Record<string, unknown>
  currentNodeId?: string
  progress?: { done: number; total: number }
  /** Per-node status in topological order; what the in-chat card steps through. */
  nodes?: TuiWorkflowNodeProgress[]
  /**
   * Rows a single node reports about its own work (`AgentDag` units and the
   * integration pass). When present, the task panel counts these instead of the
   * outer graph nodes, which is what the user actually asked for.
   */
  subProgress?: TuiWorkflowNodeProgress[]
  progressBasis?: 'graph' | 'subnodes'
  /** The run's report was handed to the session (possibly queued). */
  notified?: boolean
  /** Why the wake-up was refused; the run still finished. */
  wakeError?: string
}

export type TuiWorkflowTemplate = {
  id: string
  name: string
  description: string
  /** The ComfyUI-shaped graph; the panel only forwards it back to the host. */
  prompt: Record<string, unknown>
  resources?: Record<string, unknown>
  createdAt: string
  updatedAt: string
  /** Merged from the program's built-ins, not stored in the user's directory. */
  builtin?: boolean
  /** Only the owning mechanism may start this template (design tree). */
  trigger?: 'design-tree'
  /** Built-in that user files may not shadow or edit. */
  locked?: boolean
}

/**
 * A scheduled task, as the host's `Scheduler` reports it.
 *
 * Mirrors `tui/src/agent/scheduler.ts`: `runAt`/`firedAt`/`cancelledAt` are epoch
 * ms (JSON has no dates), and `note`/`lastError` carry the host's reason when a
 * firing did not reach its conversation. `restored` marks a row re-armed from
 * the persisted file after a host restart.
 */
export type TuiSchedulerJobStatus = 'scheduled' | 'fired' | 'cancelled'

export type TuiSchedulerJob = {
  id: string
  task: string
  runAt: number
  intervalMs?: number
  sessionId?: string
  status: TuiSchedulerJobStatus
  createdAt: number
  firedAt?: number
  cancelledAt?: number
  fireCount?: number
  lastError?: string
  note?: string
  restored?: boolean
}

/**
 * The spec-kit index, as `/spec/index` and `/spec/read` return it.
 *
 * Mirrors `tui/src/plugins/spec/store.ts`: the workspace index lists features by
 * size and stage; one feature's index lists its artifacts and their `##`
 * sections. Section text is fetched separately — the map is small, a plan is not.
 */
export type TuiSpecSection = {
  anchor: string
  title: string
  start: number
  end: number
  chars: number
}

export type TuiSpecArtifact = {
  id: string
  file: string
  title: string
  chars: number
  tokens: number
  sections: TuiSpecSection[] | null
  files?: string[]
}

export type TuiSpecFeature = {
  id: string
  title: string
  stage: string
  dir: string
  updatedAt: number
  artifacts: TuiSpecArtifact[]
}

export type TuiSpecSummary = {
  id: string
  title: string
  stage: string
  dir: string
  updatedAt: number
  artifactCount: number
  tokens: number
}

export type TuiSpecWorkspaceIndex = {
  version: number
  updatedAt: number
  features: TuiSpecSummary[]
}

export type TuiSpecReadResult = {
  ok: true
  feature?: string
  artifact: string
  section?: string
  text: string
  chars: number
  truncated: boolean
  nextOffset: number | null
  sections: TuiSpecSection[]
}
