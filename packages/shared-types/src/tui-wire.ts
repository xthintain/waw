// TUI 宿主 wire 契约：host（tui/src/host）⇄ TUI CLI ⇄ desktop 壳。
//
// 这里只收纳三方**逐字一致**的叶子类型。以下形状有意不合并（各端是子集或扩展，
// 合并会改变其中一端的类型语义）：
// - `StreamBlock`：TUI 内核块带 `callId`/`taskId`/`stats`，TUI 渲染块另有 `expanded`/`live`，
//   desktop 只取它渲染需要的字段。
// - `AgentEvent`：desktop 是子集（另有 `host` / `host_restarted` / `stream_gap` 桥事件）。
// - `ContextStats`：TUI 的 `reason` 是字面量联合，desktop 记作 string。
// - `Suggestion`：TUI 要求 `sessionId`，desktop 按落盘形态记作可选。
// - `ParallelTask`/`ParallelFile`：desktop 子集（少 `aside`，且文件条目来自展开的 delta）。
// 这些差异由 `desktop/agent-desktop/src/agent/tui-types.test.ts` 的 parity 断言守住；
// 合并它们属于协议变更，不在架构整理范围内。

/** 工具卡状态（流式块与工具行共用）。 */
export type TuiToolStatus = 'run' | 'done' | 'err'

/** 用户消息随附的附件元信息（不含内容）。 */
export type TuiAttachmentMeta = {
  name: string
  size: number
  contentType: string
}

/** 运行内的文件改动计数（meta 块的编辑清单）。 */
export type TuiFileEdit = {
  path: string
  added: number
  removed: number
  /**
   * The file was written, but its line delta could not be counted — a remote
   * workspace's files are not on this machine, and a shell redirect has no
   * patch to measure. `added`/`removed` are then meaningless, not zero.
   */
  unknown?: boolean
}

// ── 汇报面板（ui::report） ─────────────────────────────────────────────

export type TuiReportStatus = 'running' | 'done' | 'failed' | 'partial' | 'cancelled'
export type TuiReportStepState = 'pending' | 'running' | 'done' | 'failed' | 'skipped'

export type TuiReportStep = {
  key: string
  label: string
  state: TuiReportStepState
  detail?: string
}

export type TuiReportFact = {
  label: string
  value: string
  tone?: 'ok' | 'warn' | 'bad'
}

export type TuiReportArtifact = {
  label: string
  path?: string
  url?: string
  note?: string
}

/** 汇报面板的一块。 */
export type TuiReport = {
  id: string
  sessionId: string
  title: string
  status: TuiReportStatus
  note?: string
  steps?: TuiReportStep[]
  summary?: string
  facts?: TuiReportFact[]
  artifacts?: TuiReportArtifact[]
  createdAt: number
  updatedAt: number
}

// ── 画廊（ui::present，HITL 的 present 形态） ──────────────────────────

export type TuiPresentItem = {
  id?: string
  kind: 'image' | 'file' | 'mermaid' | 'markdown' | 'text' | 'html'
  title?: string
  caption?: string
  path?: string
  url?: string
  dataUrl?: string
  mermaid?: string
  markdown?: string
  text?: string
  html?: string
  filename?: string
}

export type TuiPresentRequest = {
  prompt?: string
  mode?: 'pick_one' | 'pick_many' | 'confirm'
  allowSkip?: boolean
  layout?: 'nine' | 'grid' | 'list' | 'row' | 'custom'
  css?: string
  html?: string
  items: TuiPresentItem[]
}

// ── 后台任务（cmd::task / task_updated） ──────────────────────────────

export type TuiTaskStatus = 'running' | 'done' | 'failed' | 'killed' | 'lost'
export type TuiTaskWakeState = 'none' | 'pending' | 'queued' | 'woken' | 'skipped'

export type TuiTaskSummary = {
  id: string
  kind: 'shell'
  /** 拥有该任务的会话；缺省表示无法被唤醒。 */
  sessionId?: string
  command: string
  cwd: string
  pid?: number
  status: TuiTaskStatus
  startedAt: string
  detachedAt?: string
  endedAt?: string
  durationMs?: number
  exitCode: number | null
  /** 前台预算在进程结束前用尽。 */
  timedOut: boolean
  /** 完成通知是否要送进会话。 */
  notify: boolean
  wake: TuiTaskWakeState
  wakeReason?: string
  /** 结果是否已被模型或用户看过。 */
  delivered: boolean
  bytesOut: number
  bytesErr: number
  logTruncated: boolean
  /** 输出末尾 2 KiB，前端不必再取一次日志。 */
  tailPreview?: string
  error?: string
}

export type TuiTaskOutput = {
  taskId: string
  stdout: string
  stderr: string
  truncated: boolean
  bytesOut: number
  bytesErr: number
  logTruncated: boolean
}

// ── 设计树（cmd::design / design_tree_updated） ───────────────────────
//
// 模型把一次设计（新项目，或对现有项目的整体性修改/更新）表达成节点树：
// 项目 → 模块 → 功能 → 能力组件/功能描述。每个节点必须带 tag（该节点的
// 详细计划）。节点状态与 todo 同构，但「完成」需用户在面板确认。

export type DesignNodeKind = 'module' | 'feature' | 'capability' | 'description'

export type DesignNodeStatus =
  'pending' | 'in_progress' | 'awaiting_confirmation' | 'done' | 'blocked' | 'skipped'

export type DesignNode = {
  id: string
  /** null = 直接挂在项目根下。 */
  parentId: string | null
  kind: DesignNodeKind
  title: string
  /** 该节点的详细计划（做什么 / 边界 / 验收 / 依赖），非空。 */
  tag: string
  status: DesignNodeStatus
  /** 完成说明 / 受阻原因 / 验证证据。 */
  note?: string
  order: number
  confirmedAt?: string
  createdAt: string
  updatedAt: string
}

export type DesignIssue = {
  nodeId?: string
  code:
    | 'empty_tag'
    | 'missing_children'
    | 'duplicate_title'
    | 'unfinished'
    | 'not_implemented'
    | 'no_verdict'
  message: string
}

export type DesignVerification = {
  status: 'running' | 'passed' | 'failed'
  at: string
  /** 验证时的树版本；之后树再变即视为过期。 */
  revision: number
  /** 验证工作流 run，用于展示进度。 */
  runId?: string
  /** 已验证的功能数。 */
  checked: number
  issues: DesignIssue[]
}

export type DesignTree = {
  id: string
  sessionId: string
  /** 项目名。 */
  title: string
  objective?: string
  status: 'active' | 'done' | 'cleared'
  nodes: DesignNode[]
  /** 当前分支上正在做的节点。 */
  currentNodeId?: string
  /** 每次变更 +1。 */
  revision: number
  verification?: DesignVerification
  createdAt: string
  updatedAt: string
}
