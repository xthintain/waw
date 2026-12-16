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

/** 结构化上下文压缩摘要（meta 块 `metaKind: 'compaction'` 承载，供桌面端渲染卡片）。 */
export type TuiCompactionSummary = {
  /** 压缩前总上下文 tokens（含系统提示词、工具定义与对话历史）。 */
  beforeTokens: number
  /** 压缩后总上下文 tokens。 */
  afterTokens: number
  /** 压缩前非系统提示词对话历史 tokens。 */
  historyBeforeTokens?: number
  /** 压缩后非系统提示词对话历史 tokens。 */
  historyAfterTokens?: number
  /** 非系统提示词历史压缩比例（0–100）。 */
  historyReductionPct?: number
  /** 模型上下文窗口上限（tokens）。 */
  limitTokens?: number
  /** 触发阈值（tokens）。 */
  thresholdTokens?: number
  /** 被折叠的较早消息条数或裁剪的工具结果条数。 */
  droppedCount: number
  /** 保留原文的最近消息条数。 */
  keptCount?: number
  /** 压缩策略。 */
  mode: 'model-summary' | 'extractive' | 'tool-trim' | 'warning'
  /** 是否因 90% 硬上限强制触发。 */
  hardLimit?: boolean
  /** 是否为用户手动 `/compact` 触发。 */
  manual?: boolean
  /** 压缩前完整历史归档 ID（模型可通过 `session::read_compacted` 回查）。 */
  archiveId?: string
  /** 完成时间戳（ms）。 */
  at?: number
}

/** 结构化提示/错误（meta 块 `metaKind: 'notice'` 承载，供桌面端渲染卡片/标签）。 */
export type TuiNoticeSeverity = 'info' | 'warn' | 'error' | 'success'

export type TuiNoticeKind =
  | 'llm-retry'
  | 'llm-retry-recovered'
  | 'llm-retry-failed'
  | 'llm-error'
  | 'run-interrupted'
  | 'empty-response'
  | 'non-stream'
  | 'context-warning'
  | 'tool-loop'
  | 'continuation'
  | 'plugin'
  | 'host-restart'
  | 'local'
  | 'generic'

export type TuiNoticeData = {
  attempt?: number
  maxAttempts?: number
  retries?: number
  delayMs?: number
  retryable?: boolean
  error?: string
  provider?: string
  model?: string
  url?: string
  durationMs?: number
  chars?: number
  reason?: string
  stage?: string
  source?: string
  action?: 'open-settings' | 'open-model' | 'regenerate'
}

/** 一条结构化提示/错误；`key` 相同的连续更新（重试→恢复/失败）合并为同一张卡。 */
export type TuiNotice = {
  key: string
  kind: TuiNoticeKind
  severity: TuiNoticeSeverity
  title?: string
  data?: TuiNoticeData
  at: number
  final?: boolean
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

/**
 * Which mechanism owns a background task.
 *
 * Workflow-owned tasks are still real processes, but they belong to one run:
 * they must not wake the parent conversation or appear in its task strip. The
 * origin is carried from `BundledNestedInput` through `ToolContext` into
 * `TaskRegistry.adopt`, so the suppression is decided where the task is
 * created, not guessed later from its session id.
 */
export type TuiTaskOrigin = {
  kind: 'workflow'
  runId: string
  role?: 'dag-unit' | 'dag-integration'
  unitId?: string
  nodeId?: string
}

export type TuiTaskSummary = {
  id: string
  kind: 'shell'
  /** 拥有该任务的会话；缺省表示无法被唤醒。 */
  sessionId?: string
  /** The workflow run that owns this task, when it was started by one. */
  origin?: TuiTaskOrigin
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

// ── 执行树（cmd::design / design_tree_updated） ───────────────────────
//
// 模型把一次设计（新项目，或对现有项目的整体性修改/更新）表达成节点树：
// 项目 → 模块 → 功能 → 能力组件/功能描述。每个节点必须带 tag（该节点的
// 详细计划）。节点状态与 todo 同构；完成由模型自检后 confirm_node 确认，
// 用户在面板只能打回（不能确认）。

export type DesignNodeKind = 'module' | 'feature' | 'capability' | 'description'

export type DesignNodeStatus =
  'pending' | 'in_progress' | 'awaiting_confirmation' | 'done' | 'blocked' | 'skipped'

export type DesignNode = {
  id: string
  /** null = 直接挂在项目根下。 */
  parentId: string | null
  kind: DesignNodeKind
  title: string
  /** 该节点的详细计划（做什么 / 机制 / 策略 / 架构 / 边界 / 验收），非空。 */
  tag: string
  status: DesignNodeStatus
  /**
   * 必须先完成才能开始本节点的节点 id。
   *
   * 并行实现运行（`DesignExecution`）据此阻塞等待；手动逐分支模式忽略它。
   */
  dependsOn?: string[]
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
    | 'missing_dependency'
    | 'dependency_cycle'
    /** tag 已按标题分层，但缺少 概述 / 机制 / 验收 这几段。 */
    | 'tag_shape'
    /** 叶子节点的 tag 夹杂多个交付/验收/落点，不是原子计划。 */
    | 'tag_not_atomic'
    /** 上次验证随进程/对话中断，没有结论；只给模型，不当作给用户的错误。 */
    | 'interrupted'
    /** 最近一次并行实现的集成测试未通过，验证/收尾前必须修复并重跑。 */
    | 'integration_test_failed'
    /** 验证只读 Agent 声称通过，但没有给出可核对且存在的代码证据。 */
    | 'insufficient_evidence'
  message: string
}

/**
 * 一个功能节点上一次验证的结论，供增量验证使用。
 *
 * `fingerprint` 覆盖该 feature 自身的 tag 与全部子孙的内容；下一次 verify
 * 只重跑指纹变化或上次未通过的功能，其余沿用这里的结论。
 */
export type DesignVerifiedFeature = {
  fingerprint: string
  ok: boolean
  checkedAt: string
  /** 验证时该 feature 子树声明的落点代码摘要；无落点或旧记录时缺省。 */
  codeDigest?: string
  /** 失败时的逐项问题；通过时缺省。 */
  issues?: DesignIssue[]
}

export type DesignVerification = {
  status: 'running' | 'passed' | 'failed'
  at: string
  /** 验证结束时间（取消/完成时写入）。 */
  endedAt?: string
  /** 验证时的树版本；之后树再变即视为过期。 */
  revision: number
  /** 验证工作流 run，用于展示进度。 */
  runId?: string
  /** 已验证的功能数。 */
  checked: number
  /** 验证时整棵树落点代码摘要；与 close 时的当前摘要不一致即过期。 */
  codeDigest?: string
  issues: DesignIssue[]
  /** 每个功能的上次结论；增量验证据此跳过未变化的功能。 */
  features?: Record<string, DesignVerifiedFeature>
  /** 本轮真正重验的 feature id；空数组表示全部沿用上次结论。 */
  scope?: string[]
}

/**
 * 一个节点在一次并行实现运行里的状态。
 *
 * `waiting` 是阻塞态：依赖没全部完成前不派发 agent。依赖失败时下游直接
 * `blocked`，不再等待也不会被派发。
 */
export type DesignExecutionNodeState =
  'waiting' | 'ready' | 'running' | 'implemented' | 'failed' | 'blocked'

export type DesignExecutionEntry = {
  nodeId: string
  state: DesignExecutionNodeState
  /** 启动时的依赖快照（节点 id）；之后改树不影响本次运行。 */
  dependsOn: string[]
  attempts: number
  startedAt?: string
  endedAt?: string
  /** 实现摘要 / 失败或阻塞原因。 */
  note?: string
}

/**
 * 执行树的并行实现运行：叶子节点按依赖并发派发，全部完成后由集成 agent
 * 接线并跑真实测试。
 *
 * 运行只在内存里推进（与 workflow run 注册表同理）；树里保留的是快照，进程
 * 重启后读回 `running` 会按中断处理，不会永远挡住下一次运行。
 */
/** 两个无依赖关系的执行单元声明了同一落点；后者在本次运行中隐式等待前者。 */
export type DesignExecutionConflict = {
  /** 两个落点重叠的单元 id，按调度顺序（前者先实现）。 */
  nodeIds: [string, string]
  /** 重叠的落点路径。 */
  paths: string[]
  /** 只影响本次调度，不改树上用户声明的 dependsOn。 */
  serialized: { nodeId: string; dependsOn: string }
}

export type DesignExecution = {
  id: string
  status: 'running' | 'passed' | 'failed' | 'cancelled' | 'interrupted'
  /** `running` 时处于哪个阶段。 */
  phase?: 'implementing' | 'integrating' | 'testing'
  /** The workflow run executing this implementation (for the task panel). */
  workflowRunId?: string
  startedAt: string
  endedAt?: string
  maxConcurrent: number
  entries: DesignExecutionEntry[]
  /** 落点冲突与串行化决定（无冲突时缺省）。 */
  conflicts?: DesignExecutionConflict[]
  /** 集成阶段的真实测试结果。 */
  test?: {
    command?: string
    status: 'passed' | 'failed'
    summary?: string
    rounds?: number
  }
  error?: string
}

export type DesignTree = {
  id: string
  sessionId: string
  /** 项目名。 */
  title: string
  objective?: string
  status: 'active' | 'done' | 'cleared'
  nodes: DesignNode[]
  /** 当前分支上正在做的节点（手动逐分支模式）。 */
  currentNodeId?: string
  /** 每次变更 +1。 */
  revision: number
  verification?: DesignVerification
  /** 最近一次并行实现运行（`cmd::design::run`）。 */
  execution?: DesignExecution
  createdAt: string
  updatedAt: string
}

// ── AgentDag（工作流的动态单元图节点） ────────────────────────────────

/** 一个实现单元。`prompt` 由调用方生成，工作流只负责调度。 */
export type TuiAgentDagUnit = {
  id: string
  title?: string
  prompt: string
  /** 依赖的 unit id；依赖全部 implemented 后才派发。 */
  dependsOn?: string[]
  /** 默认 2；用尽后标 failed。 */
  maxAttempts?: number
  /** 默认 true：要求子 agent 最后一行给出 `{ok:boolean,...}`。 */
  requireVerdict?: boolean
}

export type TuiAgentDagSpec = {
  version: 1
  /** 项目/目标/约束等公共上下文；集成阶段会带上。 */
  context?: string
  /** 默认 3，clamp 1..6。 */
  maxConcurrent?: number
  /**
   * 明确允许空 units（只跑集成）。默认拒绝：空 spec 通常是填充写错，
   * 不该悄悄变成一次集成调用。
   */
  allowEmpty?: boolean
  units: TuiAgentDagUnit[]
}

export type TuiAgentDagUnitResult = {
  id: string
  title?: string
  status: 'implemented' | 'failed' | 'blocked'
  attempts: number
  /** 子 agent 的完整 verdict（至少含 ok）。 */
  verdict?: unknown
  error?: string
}

export type TuiAgentDagIntegrationResult = {
  status: 'completed' | 'failed' | 'skipped'
  verdict?: unknown
  error?: string
}

export type TuiAgentDagResult = {
  ok: boolean
  units: TuiAgentDagUnitResult[]
  integration?: TuiAgentDagIntegrationResult
  error?: string
}
