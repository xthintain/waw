// 前后端共享契约：agent 流式通信、会话 memory、checkpoint、附件上传。
// monorepo 内直接以 TS 源码作为入口（pnpm workspace 跨包读源码，省构建）。

/** 持久化的工具执行快照（memory_sync / UI 消息落盘）。 */
export interface SessionToolRun {
  callId: string
  tool: string
  args: unknown
  status: 'running' | 'success' | 'error'
  result?: CallToolResult
  startedAt: number
  finishedAt?: number
  /** wire 瘦身：结果正文已截断（仅影响 sync/history 下发，不改落盘权威） */
  truncated?: boolean
}

/** 助手思考块（与正文/工具按事件顺序交错；流式时直接在正文时间线展示）。 */
export interface SessionThinkingBlock {
  kind: 'thinking'
  id: string
  text: string
  status: 'streaming' | 'done'
  startedAt: number
  finishedAt?: number
}

/** 助手消息结构化内容块：思考 / 文本 / 工具按事件顺序交错。 */
export type SessionAssistantBlock =
  { kind: 'text'; text: string } | { kind: 'tool'; run: SessionToolRun } | SessionThinkingBlock

/** 会话内面向 UI 的消息（与 LLM messages 解耦：工具轮次可折叠为展示文本）。 */
export interface SessionMessage {
  id: string
  role: 'user' | 'assistant' | 'system'
  text: string
  createdAt: string
  /** 本条消息关联的附件（用户上传 / agent 产出） */
  attachments?: AttachmentRef[]
  /** 助手消息结构化块；重连 memory_sync 时用于还原 ToolExecutionCard */
  blocks?: SessionAssistantBlock[]
}

/** /goal 持久目标状态（对齐 Codex CLI Goals 生命周期） */
export type SessionGoalStatus =
  'clarifying' | 'awaiting_confirm' | 'active' | 'paused' | 'interrupted' | 'complete' | 'cleared'

export type SessionGoalPauseReason = 'user' | 'interrupt' | 'disconnect' | 'max_iterations'

/** 服务端 pursuit 轮询相位（不进 UI 长文） */
export type SessionGoalPursuitPhase = 'clarify' | 'audit' | 'continue'

export interface SessionGoal {
  objective: string
  status: SessionGoalStatus
  startedAt: string
  updatedAt: string
  /** 追求目标累计 token（估算） */
  tokensUsed: number
  /** 追求目标累计墙钟秒数 */
  timeUsedSeconds: number
  tokenBudget?: number
  /** 服务端自动续跑轮次（不含用户首条） */
  iterationCount: number
  /** subagent 澄清后的验收口径 */
  clarifiedObjective?: string
  pauseReason?: SessionGoalPauseReason
  pursuitPhase?: SessionGoalPursuitPhase
}

/** Plan 模式：建项目 / 做功能 / 解问题 */
export type SessionPlanKind = 'project' | 'feature' | 'problem'
export type SessionPlanStatus = 'active' | 'paused' | 'done' | 'cleared'
export type PlanTodoStatus = 'pending' | 'in_progress' | 'completed' | 'skipped'

/** 有序必须完成项（权威在 .waw/plans，不进模型上下文） */
export interface PlanTodoItem {
  id: string
  order: number
  title: string
  mustComplete: boolean
  status: PlanTodoStatus
  /** scaffold 步骤键，如 gather-requirements / write-principles */
  scaffoldStep: string
  /** plan.md 内锚点（标题 slug） */
  detailAnchor: string
}

export interface SessionPlan {
  id: string
  sessionId: string
  kind: SessionPlanKind
  title: string
  objective: string
  status: SessionPlanStatus
  todos: PlanTodoItem[]
  /** 相对 workspaceRoot：.waw/plans/<id> */
  planDir: string
  createdAt: string
  updatedAt: string
}

export type PlanHitlAction = 'create' | 'update_todo' | 'delete_todo' | 'clear'

/** HITL 种类：提问、审批、向用户展示并选择。 */
export type HitlKind =
  'prompt' | 'shell_approval' | 'workspace_switch' | 'plan_approval' | 'present'

/** 展示给用户的一项：图/文件走 previewUrl；图示/文走内联源；html 为卡片内隔离片段。 */
export type PresentItemKind = 'image' | 'file' | 'mermaid' | 'markdown' | 'text' | 'html'

export type PresentSelectMode = 'pick_one' | 'pick_many' | 'confirm'

/** 隔离画廊排版：nine=三列方形九宫格；grid=自适应；list/row；custom=模型 html 为主。 */
export type PresentLayout = 'nine' | 'grid' | 'list' | 'row' | 'custom'

/** 展示项归属：审计/checkpoint 用；不含绝对路径与文件字节。 */
export type PresentOriginKind = 'workspace' | 'https' | 'data_url' | 'inline'

export interface PresentProvenance {
  origin: PresentOriginKind
  /** 相对 primary 根；workspace 来源 */
  relPath?: string
  /** https 来源的完整 URL */
  url?: string
  /** data_url 内容 sha256 hex，便于对账、不落原字节 */
  contentSha256?: string
  size?: number
}

export interface PresentItem {
  id: string
  kind: PresentItemKind
  title?: string
  caption?: string
  /** 工作区文件预览：相对 /api 的路径（JWT 拉取）或 https URL */
  previewUrl?: string
  mime?: string
  filename?: string
  size?: number
  mermaid?: string
  markdown?: string
  text?: string
  /** kind=html：卡片内 HTML 片段（服务端/前端会消毒） */
  html?: string
  provenance?: PresentProvenance
}

export interface PresentHitl {
  mode: PresentSelectMode
  allowSkip: boolean
  items: PresentItem[]
  layout?: PresentLayout
  /** 追加到默认皮肤之后的 CSS（消毒：禁 url/@import） */
  css?: string
  /** 替换画廊 DOM；可用 {{cards}} 嵌入默认卡片。点选须 data-present-id */
  html?: string
}

/** HITL 等待态：普通提问、Shell 黑名单、工作区切换、Plan 工具审批、展示选择。 */
export interface PendingHitl {
  callId: string
  prompt: string
  /** 所属会话：多标签 sync / hitl_resolved 时按会话清弹窗 */
  sessionId?: string
  kind?: HitlKind
  shell?: { command: string; matchedRule: string }
  workspace?: {
    /** move_workspace | move_session | set_global */
    mode?: 'move_workspace' | 'move_session' | 'set_global'
    from: string
    to: string
    reason?: string
    workspaceId?: string
    workspaceName?: string
    targetWorkspaceId?: string
    targetWorkspaceName?: string
  }
  plan?: {
    action: PlanHitlAction
    planId?: string
    title?: string
    /** 默认 30000；超时服务端自动同意 */
    timeoutMs: number
  }
  /** ui::present：卡片画廊，用户选择后 hitl_response JSON */
  present?: PresentHitl
}

/** 断点摘要：重连 sync 时下发，前端据此展示续跑/HITL。 */
export interface CheckpointSummary {
  requestId: string
  status: 'awaiting_hitl' | 'interrupted'
  pendingHitl?: PendingHitl
  updatedAt: string
}

/** Shell 黑名单审批：前端 hitl_response.response 约定值 */
export const SHELL_HITL_APPROVE = 'approve'
export const SHELL_HITL_DENY = 'deny'

/** 工作区根目录切换审批：与 Shell 共用 approve/deny 词表 */
export const WORKSPACE_HITL_APPROVE = SHELL_HITL_APPROVE
export const WORKSPACE_HITL_DENY = SHELL_HITL_DENY

/** Plan 工具审批（模型发起；30s 无响应默认同意） */
export const PLAN_HITL_APPROVE = SHELL_HITL_APPROVE
export const PLAN_HITL_DENY = SHELL_HITL_DENY
export const PLAN_HITL_TIMEOUT_MS = 30_000

/** 附件元数据（上传完成后方可用于对话）。 */
export interface Attachment {
  id: string
  userId: string
  filename: string
  contentType: string
  size: number
  /** SHA-256 hex；秒传与完整性校验 */
  contentHash?: string
  status: 'pending' | 'uploading' | 'ready' | 'failed'
  /** 可读下载/预览 URL（短 TTL 预签名或网关代理） */
  url?: string
  /** 图片缩略图 URL（可选） */
  thumbUrl?: string
  createdAt: string
}

/** 消息内轻量引用（不重复传大字段）。 */
export type AttachmentRef = Pick<
  Attachment,
  'id' | 'filename' | 'contentType' | 'size' | 'url' | 'thumbUrl'
>

/** 上传策略常量（前后端共用，避免魔法数漂移）。 */
export const UPLOAD_POLICY = {
  /** ≤ 此值直传；> 走分块（字节） */
  chunkThresholdBytes: 16 * 1024 * 1024,
  /** 单文件上限 */
  maxFileBytes: 50 * 1024 * 1024,
  /** 分块大小（大文件） */
  partSizeBytes: 8 * 1024 * 1024,
  /** 分块并行上限 */
  maxParallelParts: 3,
  /** 用户上传限流：次/小时（Q50） */
  rateLimitPerHour: 10,
  /** 允许的 MIME 前缀/精确值 */
  allowedMime: [
    'image/jpeg',
    'image/png',
    'image/gif',
    'image/webp',
    'application/pdf',
    'text/plain',
    'text/markdown',
    'text/csv',
    'application/json',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ],
} as const

export interface UploadInitRequest {
  filename: string
  size: number
  contentType: string
  /** 可选：客户端预计算 SHA-256，用于秒传 */
  contentHash?: string
}

export interface UploadInitResponse {
  attachmentId: string
  /** direct=小文件一次 PUT；multipart=分块 */
  mode: 'direct' | 'multipart'
  /** 秒传命中：已有 ready 附件，无需再传 */
  deduped?: boolean
  attachment?: Attachment
  /** direct：整文件上传 URL */
  uploadUrl?: string
  /** multipart */
  partSize?: number
  partCount?: number
}

export interface UploadPartUrlResponse {
  partNumber: number
  uploadUrl: string
}

export interface UploadCompleteRequest {
  /** 可选二次校验 */
  contentHash?: string
  partCount?: number
}

/** agent 运行向浏览器推送的事件（WebSocket 服务端 → 浏览器） */
export type AgentStreamEvent =
  | { type: 'token'; text: string; requestId: string }
  /** 模型推理/思考增量（与正文 token 分离） */
  | { type: 'thinking'; text: string; requestId: string }
  | { type: 'tool_call'; tool: string; args: unknown; callId: string; requestId: string }
  | { type: 'tool_result'; callId: string; result: CallToolResult; requestId: string }
  | {
      type: 'human_in_the_loop'
      prompt: string
      callId: string
      requestId: string
      sessionId?: string
      /** 缺省等同 prompt（human_input）；审批弹窗或 ui::present 画廊 */
      kind?: HitlKind
      present?: PresentHitl
      shell?: { command: string; matchedRule: string }
      workspace?: {
        mode?: 'move_workspace' | 'move_session' | 'set_global'
        from: string
        to: string
        reason?: string
        workspaceId?: string
        workspaceName?: string
        targetWorkspaceId?: string
        targetWorkspaceName?: string
      }
      plan?: {
        action: PlanHitlAction
        planId?: string
        title?: string
        timeoutMs: number
      }
    }
  /** HITL 已解除（用户同意/拒绝、超时默认同意、中断）：所有在线客户端应收起同 callId 弹窗 */
  | {
      type: 'hitl_resolved'
      callId: string
      sessionId: string
      requestId?: string
    }
  | { type: 'done'; requestId: string }
  | { type: 'error'; message: string; requestId: string }
  | {
      type: 'interrupted'
      requestId: string
      sessionId: string
      reason: 'user_interrupt' | 'disconnect' | 'client_abort' | 'regenerate'
    }
  | {
      type: 'memory_sync'
      sessionId: string
      messages: SessionMessage[]
      checkpoint: CheckpointSummary | null
      /** 会话元数据（模型默认推理、Git 分支等） */
      sessionMeta?: SessionRuntimeMeta
      /** 当前会话 /goal 状态（若有） */
      goal?: SessionGoal | null
      /** 当前会话 Plan 索引（若有；TODO 权威在工作区文件） */
      plan?: SessionPlan | null
      /** 是否还有更早 UI 消息未下发（可 history_load） */
      hasMoreOlder?: boolean
      /** 会话 UI 消息总数（未窗口前） */
      totalCount?: number
      /** 重连时后台仍在运行的任务快照（前端据此恢复 busy + 中断按钮 + 本轮计时） */
      activeRun?: {
        requestId: string
        /** 本轮 run 开始时间（ISO）；刷新/重连后前端用它续计时，而不是从 0 再计 */
        startedAt?: string
        /** 半截正文（若有） */
        text?: string
        /** 半截结构化块（若有） */
        blocks?: SessionAssistantBlock[]
      } | null
    }
  | {
      type: 'history_page'
      sessionId: string
      /** 比 beforeMessageId 更早的一页（时间序旧→新） */
      messages: SessionMessage[]
      hasMoreOlder: boolean
      /** 客户端请求时的锚点（本页应插在该 id 之前） */
      beforeMessageId: string
    }
  | { type: 'goal_updated'; sessionId: string; goal: SessionGoal | null }
  | { type: 'plan_updated'; sessionId: string; plan: SessionPlan | null }
  | { type: 'goal_iteration'; requestId: string; iteration: number }
  | {
      type: 'run_started'
      requestId: string
      startedAt: string
      sessionId: string
      /** 新对话/新 run 开始即冻结的上下文上限与压缩阈值（服务端权威，对话内不变） */
      limitTokens?: number
      thresholdTokens?: number
    }
  | {
      type: 'context_stats'
      requestId: string
      sessionId: string
      usedTokens: number
      limitTokens: number
      thresholdTokens: number
      compressed: boolean
      /** 异步上下文压缩进行中（模型压缩尚未完成） */
      compressing?: boolean
    }
  | {
      type: 'run_timing'
      requestId: string
      elapsedMs: number
      endedAt: string
    }
  /** 服务端 run 收尾主动广播（对话主动触发）：带 sessionId，前端据此无条件转换该会话运行态并收尾相关调用 */
  | {
      type: 'run_ended'
      sessionId: string
      requestId: string
      outcome: 'done' | 'interrupted'
    }
  /** 用户排队消息已写入运行动作队列（插队成功） */
  | {
      type: 'queued'
      sessionId: string
      seq: number
      text: string
    }
  /** 插件/工具集合已变更（install/import/reload/load_tools 等），前端可据此拉取最新 plugin-hub */
  | {
      type: 'plugins_updated'
      /** 触发时间戳（ms），用于前端节流/去重 */
      ts: number
      reason?: string
    }
  | {
      type: 'session_updated'
      sessionId: string
      title: string
    }
  /** workflow run 状态变更主动推送（替代前端高频轮询 getRun） */
  | {
      type: 'workflow_run_updated'
      sessionId: string
      runId: string
      status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'
    }

/** 推理强度（UI 统一英文档；上游不支持的档由 llm-compat 映射） */
export const LLM_REASONING_EFFORTS = [
  'off',
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const
export type LlmReasoningEffort = (typeof LLM_REASONING_EFFORTS)[number]

export function isLlmReasoningEffort(raw: unknown): raw is LlmReasoningEffort {
  return typeof raw === 'string' && (LLM_REASONING_EFFORTS as readonly string[]).includes(raw)
}

export function parseLlmReasoningEffort(
  raw: unknown,
  fallback: LlmReasoningEffort = 'off',
): LlmReasoningEffort {
  if (raw === 'ultra') return 'max'
  return isLlmReasoningEffort(raw) ? raw : fallback
}

/** 浏览器向 agent 发送的控制消息 */
export type AgentControlMessage =
  | {
      type: 'run'
      agentId: string
      input: string
      sessionId: string
      /** Hub 模型条目 id；省略则用当前 active 模型 */
      modelId?: string
      /** 推理强度；省略或 off 时不传上游 */
      reasoningEffort?: LlmReasoningEffort
      /** 已 ready 的附件 id */
      attachmentIds?: string[]
      /** 客户端附带的轻量元数据，供 runner 拼进上下文 */
      attachments?: AttachmentRef[]
      /** /goal 设定：与会话首条 run 同发，服务端在 create session 后写入 goal */
      goalObjective?: string
    }
  | {
      type: 'queue'
      sessionId: string
      /** 用户对话进行中插入的消息（插队信号） */
      input: string
      /** 排队消息附带附件 */
      attachmentIds?: string[]
      attachments?: AttachmentRef[]
    }
  | { type: 'interrupt'; requestId: string; sessionId?: string }
  | {
      type: 'hitl_response'
      callId: string
      response: string
      /** 用户随 HITL 回复附带的一次性附件（图片走 OCR 注入，不持久化到会话历史） */
      attachmentIds?: string[]
      /** 客户端附带的附件元数据，供 HITL 图片 OCR 注入（与 run 消息一致） */
      attachments?: AttachmentRef[]
    }
  | {
      type: 'sync'
      sessionId: string
      /** 首包最近 N 条；省略则服务端默认窗口 */
      limit?: number
    }
  | {
      type: 'history_load'
      sessionId: string
      /** 加载该消息 id 之前（更早）的一页 */
      beforeMessageId: string
      limit?: number
    }
  | {
      type: 'resume'
      sessionId: string
      requestId?: string
      /** 续跑时当前 UI 模型/推理强度（中断后切换时须带上） */
      modelId?: string
      reasoningEffort?: LlmReasoningEffort
    }
  | {
      type: 'goal_control'
      sessionId: string
      action: 'set' | 'pause' | 'resume' | 'clear' | 'get' | 'confirm'
      /** set 时必填；最长 4000 字符 */
      objective?: string
    }
  | {
      type: 'plan_control'
      sessionId: string
      action:
        'create' | 'pause' | 'resume' | 'done' | 'get' | 'clear' | 'update_todo' | 'delete_todo'
      /** create 时：目标描述 */
      objective?: string
      /** create 时可选：project | feature | problem */
      kind?: SessionPlanKind
      title?: string
      /** update_todo / delete_todo */
      todoId?: string
      /** update_todo：可改正文标题与/或状态 */
      todoTitle?: string
      todoStatus?: PlanTodoStatus
    }
  | {
      type: 'regenerate'
      agentId: string
      sessionId: string
      /** 续跑时当前 UI 模型/推理强度（中断后切换时须带上） */
      modelId?: string
      reasoningEffort?: LlmReasoningEffort
    }

export interface Session {
  id: string
  userId: string
  title: string
  createdAt: string
  updatedAt: string
  /** 归档后不出现在默认历史列表 */
  archived?: boolean
  /** 本会话选用的 Hub 模型 id */
  activeModelId?: string
  /** 会话级推理强度；省略则用模型 defaultReasoningEffort */
  reasoningEffort?: LlmReasoningEffort
  gitBranch?: string
  gitRemote?: string
  /** 工作流页「运行」绑定的模板 id；有值时暴露 workflow_fill_run */
  boundWorkflowTemplateId?: string
  /** 绑定的 SSH 远程目标 id；有值时 shell/计划落盘走远端 */
  remoteTargetId?: string
  /** 所属工作区 Project id（多工作区） */
  workspaceId?: string
}

/** Codex 风格本地工作区 Project：primary + 可选 extraRoots */
export interface WorkspaceProject {
  id: string
  userId: string
  name: string
  /** Git / AGENTS.md / Plan / 默认 cwd */
  primaryRoot: string
  /** 额外可读写根（不含 primary） */
  extraRoots: string[]
  /** Project 默认远程目标；会话可覆盖 */
  remoteTargetId?: string
  archived?: boolean
  createdAt: string
  updatedAt: string
  sessionCount?: number
}

/** 目录浏览：新建/编辑工作区时选择绝对路径的只读目录列表 */
export interface BrowseDirectoryRequest {
  /** 绝对路径；空/缺省从根开始 */
  path?: string
}

export interface BrowseDirectoryEntry {
  /** 子目录绝对路径 */
  path: string
  /** 子目录名 */
  name: string
}

export interface BrowseDirectoryResult {
  /** 当前目录绝对路径 */
  path: string
  /** 父目录绝对路径（根目录为 null） */
  parent?: string | null
  /** 子目录列表（仅目录，不含文件） */
  directories: BrowseDirectoryEntry[]
  /** 是否存在/可访问 */
  ok: boolean
  error?: string
}

/** 在已存在父目录下创建一个单层工作区目录。 */
export interface CreateWorkspaceDirectoryRequest {
  /** 已存在的绝对父目录 */
  parentPath: string
  /** 单层文件夹名，不可包含路径分隔符 */
  name: string
}

export interface CreateWorkspaceDirectoryResult {
  /** 新建目录的绝对路径 */
  path: string
}

export interface CreateWorkspaceProjectRequest {
  name: string
  primaryRoot: string
  extraRoots?: string[]
  remoteTargetId?: string | null
}

export type UpdateWorkspaceProjectRequest = Partial<{
  name: string
  primaryRoot: string
  extraRoots: string[]
  remoteTargetId: string | null
  archived: boolean
}>

/** SSH 远程目标鉴权（不存私钥内容） */
export type RemoteTargetAuth =
  | { kind: 'privateKey'; privateKeyPath: string }
  | { kind: 'sshConfig'; sshConfigHost: string }
  /** 本机管道拉起 Go agent（开发/单测） */
  | { kind: 'local' }
  /** 预装 agent 经 WS 逆向连入（按 agentId 路由） */
  | { kind: 'agentWs'; agentId: string }

export interface RemoteTarget {
  id: string
  name: string
  /** 直连时使用；sshConfig 模式下可省略 */
  host?: string
  port?: number
  user?: string
  auth: RemoteTargetAuth
  remoteWorkspaceRoot: string
  createdAt: string
  updatedAt: string
}

export interface CreateRemoteTargetRequest {
  name: string
  host?: string
  port?: number
  user?: string
  auth: RemoteTargetAuth
  remoteWorkspaceRoot: string
}

export type UpdateRemoteTargetRequest = Partial<CreateRemoteTargetRequest>

export interface RemoteTargetTestResult {
  ok: boolean
  latencyMs: number
  message: string
  remoteHostname?: string
}

export type RemoteConnectionStatus = 'disconnected' | 'connecting' | 'online' | 'error'

/** sync / 对话页展示用会话运行时元数据 */
export interface SessionRuntimeMeta {
  activeModelId?: string
  reasoningEffort?: LlmReasoningEffort
  defaultReasoningEffort?: LlmReasoningEffort
  supportedReasoningEfforts?: LlmReasoningEffort[]
  gitBranch?: string
  gitRemote?: string
  remoteTargetId?: string
  remoteLabel?: string
  remoteWorkspaceRoot?: string
  remoteStatus?: RemoteConnectionStatus
  /** 多工作区：当前会话所属 Project */
  workspaceId?: string
  workspaceName?: string
  primaryRoot?: string
  writableRoots?: string[]
  /** 当前会话上下文用量（sync 时按 memory 估算，run 中由 context_stats 刷新） */
  usedTokens?: number
  limitTokens?: number
  thresholdTokens?: number
  compressed?: boolean
  /** 异步上下文压缩进行中 */
  compressing?: boolean
}

export interface Agent {
  id: string
  userId: string
  name: string
  model: string
  tools: string[]
  createdAt: string
}

/** 插件 Hub 聚合类型：MCP server / Skill / 通用 Plugin 包 / 内置 hook（无工具、仅执行后钩子） */
export type PluginKind = 'mcp' | 'skill' | 'plugin' | 'hook'

/** Hub 条目运行态（仅 MCP 有 connected/error；其余为 installed/disabled） */
export type PluginHubStatus = 'installed' | 'connected' | 'error' | 'disabled'

export interface McpHubConfig {
  command: string
  args?: string[]
  env?: Record<string, string>
  /** npm 安装来源；手动填写 command 时为 manual（历史 github 条目只读展示） */
  installSource?: 'npm' | 'github' | 'manual'
  /** 原始 npm 包名（不含版本） */
  packageRef?: string
  /** 用户请求的版本（可空 = latest） */
  version?: string
  /** npm 解析后的实际版本 */
  resolvedVersion?: string
  /** 项目本地安装目录（相对或绝对），如 data/plugins/<id> */
  installPath?: string
  /** 最近一次成功连接时列出的工具名（进程未启动时供 search/load 解析） */
  discoveredTools?: Array<{ name: string; description?: string }>
}

export interface SkillHubConfig {
  /** skill 目录或标识符（如 .cursor/skills/xxx/SKILL.md） */
  path: string
  host?: 'cursor' | 'claude' | 'codex' | 'kimi' | string
  /** 绑定为一个 skill 的 md 文件（相对 path，SKILL.md 在前）；空则只读主 SKILL.md */
  files?: string[]
  /** 源宿主根目录（聚合为"书"的根，如 my_idea/web-reverse） */
  root?: string
  /** 复制到项目本地的路径（如 data/plugins/web-reverse） */
  installPath?: string
  /** 书内子 skill 元数据（整体复制宿主目录时收集） */
  skills?: Array<{
    name: string
    path: string
    description?: string
  }>
}

export type PluginPackageSource = 'npm' | 'local'

export interface PluginPackageConfig {
  /** npm 包名或本地路径 */
  packageRef: string
  version?: string
  source?: PluginPackageSource
}

export type PluginHubConfig = McpHubConfig | SkillHubConfig | PluginPackageConfig

/** 插件 Hub 条目：只管工具信息/配置/安装/删除，不含运行时编排 */
export interface PluginHubEntry {
  id: string
  kind: PluginKind
  name: string
  description?: string
  config: PluginHubConfig
  status: PluginHubStatus
  statusMessage?: string
  toolCount: number
  tools: ToolDefinition[]
  /** 内置工具包等不可删除条目 */
  readonly?: boolean
  /** 进程是否已激活/已连接（与本轮 tools[] 广告面解耦；扩展工具需 load_tools） */
  loaded?: boolean
  /** 累计使用次数（扩展工具 brief 目录排序） */
  useCount?: number
  installedAt: string
  updatedAt: string
}

export interface InstallPluginRequest {
  kind: PluginKind
  name: string
  description?: string
  config: PluginHubConfig
}

export interface UpdatePluginRequest {
  name?: string
  description?: string
  config?: PluginHubConfig
}

/** npm 一键安装：包名解析为 MCP npx 启动配置 */
export interface InstallPluginRefRequest {
  /** npm 包名（如 browser-use-mcp、@scope/pkg） */
  ref: string
  name?: string
  version?: string
  description?: string
  env?: Record<string, string>
}

/**
 * 模型/agent 自主安装插件的预设接口。
 * 与 InstallPluginRefRequest 同形，保留 requestedBy 供审计与后续策略扩展。
 */
export interface AgentInstallPluginRequest extends InstallPluginRefRequest {
  requestedBy?: 'agent' | 'user' | 'system'
}

/** Claude (.mcp.json) / Codex (config.toml) MCP 配置导入 */
export type PluginImportSource = 'claude' | 'codex' | 'auto'

export interface ImportPluginsRequest {
  /** 原始配置文本（JSON / TOML） */
  content: string
  /** 默认 auto：先试 JSON mcpServers，再试 TOML mcp_servers */
  source?: PluginImportSource
  /**
   * 已存在同名插件时的策略：
   * - skip（默认）：跳过
   * - error：该条记入 errors，不安装
   * - replace：先卸载再装（仅非 readonly）
   */
  onExists?: 'skip' | 'error' | 'replace'
}

export interface ImportPluginSkipped {
  name: string
  reason: string
}

export interface ImportPluginError {
  name?: string
  message: string
}

export interface ImportPluginsResult {
  detectedSource: 'claude' | 'codex'
  installed: PluginHubEntry[]
  skipped: ImportPluginSkipped[]
  errors: ImportPluginError[]
}

/** resolve-ref 预览结果 */
export interface ResolvePluginRefResult {
  source: 'npm'
  ref: string
  /** 规范化包名（不含版本） */
  packageName: string
  version?: string
  suggestedName: string
  /** 传给 npm install 的 spec（pkg 或 pkg@version） */
  installSpec: string
  /** 待本地安装的 MCP 元数据（command 在 install 后写入） */
  mcpConfig: McpHubConfig
}

/** npm 模糊搜索（相似插件） */
export interface SearchPluginRefRequest {
  /** 搜索关键词（包名片段 / 描述） */
  q: string
  /** 返回条数，默认 8，最大 20 */
  limit?: number
}

export interface SearchPluginRefHit {
  name: string
  version: string
  description?: string
  /** npm 综合分（越高越相关） */
  score: number
  keywords?: string[]
}

export interface SearchPluginRefResult {
  query: string
  hits: SearchPluginRefHit[]
}

export interface ToolDefinition {
  name: string
  description?: string
  inputSchema: {
    type: 'object'
    properties?: Record<string, unknown>
    required?: string[]
  }
  source?: 'builtin' | 'mcp' | 'skill' | 'plugin'
  /** 所属 Hub 条目 id */
  pluginId?: string
  pluginName?: string
  /** 内置工具族系（workflow/fs/shell/sandbox/plugin/tool/web/session/workspace/cmd/misc/code/ui）；非内置工具缺省 */
  category?: string
  /** 内置工具使用规范（自动注入 system prompt 帮助段）；未填则不生成独立帮助条目 */
  usage?: string
}

/** 工具目录条目（GET /tools/catalog）：前端按此建字典，避免硬编码工具名/分类。 */
export interface ToolCatalogEntry {
  name: string
  /** 展示名：`cmd::` 前缀已裁剪（最后一节向前） */
  displayName: string
  /** 族系（workflow/fs/shell/sandbox/plugin/tool/web/session/workspace/cmd/misc） */
  category?: string
  description?: string
  /** 是否内置 */
  source?: 'builtin' | 'mcp' | 'skill' | 'plugin'
}

export interface CallToolResult {
  content: Array<{ type: 'text'; text: string } | { type: 'json'; json: unknown }>
  isError?: boolean
  /** 工具执行后 hook 报告：始终给 UI；inject=true 的才会追加进 content 给模型 */
  hooks?: ToolHookReport[]
}

/** 内置 post-tool hook 在聊天工具卡上的展示项。 */
export interface ToolHookReport {
  pluginId: string
  name: string
  status: 'pass' | 'fail' | 'skip'
  /** 是否已按 hookBlock 注入模型上下文 */
  inject: boolean
  summary: string
  /** 完整检查正文，仅供 UI；不自动写入模型上下文 */
  detail?: string
}

/** LLM wire 协议（对齐 @waw/llm-compat / cc-switch apiFormat） */
export type LlmWireFormat =
  'openai_chat' | 'anthropic_messages' | 'openai_responses' | 'gemini_native'

export type LlmAuthStrategy = 'anthropic' | 'bearer' | 'claude_auth' | 'google' | 'google_oauth'

/** 内置预设（无 apiKey） */
export interface LlmProviderPresetDto {
  id: string
  name: string
  websiteUrl: string
  apiKeyUrl?: string
  category?: string
  baseUrl: string
  defaultModel: string
  wireFormat: LlmWireFormat
  authStrategy: LlmAuthStrategy
  modelsUrl?: string
  isOfficial?: boolean
  icon?: string
  iconColor?: string
  /** 自托管：安装时必须填写 Base URL（preset.baseUrl 仅示例） */
  requiresBaseUrl?: boolean
}

/** Hub 已配置供应商（不含模型、不含明文 apiKey） */
export interface LlmProviderEntry {
  id: string
  name: string
  presetId?: string
  baseUrl: string
  wireFormat: LlmWireFormat
  authStrategy: LlmAuthStrategy
  temperature: number
  websiteUrl?: string
  category?: string
  hasApiKey: boolean
  apiKeyMasked?: string
  createdAt: string
  updatedAt: string
}

/** 模型多模态能力（缺省全开） */
export interface LlmModelCapabilities {
  /** 文本对话 */
  chat: boolean
  /** 图像理解（输入图片） */
  vision: boolean
  /** 图片生成 */
  imageGeneration: boolean
}

export const DEFAULT_LLM_MODEL_CAPABILITIES: LlmModelCapabilities = {
  chat: true,
  vision: true,
  imageGeneration: true,
}

/** Hub 模型条目（归属单一供应商） */
export interface LlmModelEntry {
  id: string
  providerId: string
  /** 请求上游的模型名 */
  modelId: string
  /** 对话页展示名 */
  label?: string
  active: boolean
  /** 是否在对话页可选 */
  enabled: boolean
  /** 多模态能力开关 */
  capabilities: LlmModelCapabilities
  /** 模型上下文窗口（tokens） */
  contextTokens: number
  /** 超过此估算 tokens 时触发自动压缩 */
  compressThresholdTokens: number
  /** 最大输出 tokens */
  maxOutputTokens: number
  /** 是否向上游传推理参数 */
  reasoningEnabled: boolean
  /** 推理方言；auto=按 wire/host 推断 */
  reasoningDialect: string
  supportedReasoningEfforts: LlmReasoningEffort[]
  defaultReasoningEffort: LlmReasoningEffort
  /** UI 强度 → 上游取值覆盖 */
  reasoningEffortMap?: Partial<Record<string, string>>
  createdAt: string
  updatedAt: string
}

/** Hub 快照：供应商与模型分表，当前选用模型 ID */
export interface LlmHubSnapshot {
  providers: LlmProviderEntry[]
  models: LlmModelEntry[]
  activeModelId: string | null
}

export interface InstallLlmFromPresetRequest {
  presetId: string
  /** 可为空：部分 API 不需要 key */
  apiKey?: string
  name?: string
  /** 自托管预设必填；覆盖预设里的示例 baseUrl */
  baseUrl?: string
  /** 初始模型 ID，默认取预设 defaultModel */
  modelId?: string
  temperature?: number
}

export interface InstallLlmProviderRequest {
  name: string
  baseUrl: string
  /** 可为空：部分 API 不需要 key */
  apiKey?: string
  wireFormat?: LlmWireFormat
  authStrategy?: LlmAuthStrategy
  temperature?: number
  websiteUrl?: string
  category?: string
  /** 创建时同时添加首个模型 */
  initialModelId?: string
}

export interface AddLlmModelRequest {
  providerId: string
  modelId: string
  label?: string
  enabled?: boolean
  capabilities?: Partial<LlmModelCapabilities>
  contextTokens?: number
  compressThresholdTokens?: number
  maxOutputTokens?: number
  reasoningEnabled?: boolean
  reasoningDialect?: string
  supportedReasoningEfforts?: LlmReasoningEffort[]
  defaultReasoningEffort?: LlmReasoningEffort
  reasoningEffortMap?: Partial<Record<string, string>>
}

export interface UpdateLlmModelRequest {
  /** 请求模型 ID（改名） */
  modelId?: string
  label?: string
  enabled?: boolean
  capabilities?: Partial<LlmModelCapabilities>
  contextTokens?: number
  compressThresholdTokens?: number
  maxOutputTokens?: number
  reasoningEnabled?: boolean
  reasoningDialect?: string
  supportedReasoningEfforts?: LlmReasoningEffort[]
  defaultReasoningEffort?: LlmReasoningEffort
  reasoningEffortMap?: Partial<Record<string, string>>
}

export interface UpdateLlmProviderRequest {
  name?: string
  baseUrl?: string
  /** 留空表示不更新 */
  apiKey?: string
  wireFormat?: LlmWireFormat
  authStrategy?: LlmAuthStrategy
  temperature?: number
}

export interface UpdateSessionRequest {
  activeModelId?: string
  reasoningEffort?: LlmReasoningEffort
  gitBranch?: string
  gitRemote?: string
  boundWorkflowTemplateId?: string | null
  /** 绑定远程目标；传 null 解绑 */
  remoteTargetId?: string | null
  /** 归属工作区；传 null 解除归属 */
  workspaceId?: string | null
}

export interface InstallLlmFromPresetResult {
  provider: LlmProviderEntry
  model: LlmModelEntry
}

/** 上游模型列表探测（OpenAI 兼容 /models） */
export interface LlmProbeModelsResult {
  ok: boolean
  models: Array<{ id: string; ownedBy?: string }>
  latencyMs: number
  endpoint: string
  error?: string
}

/** 供应商健康检查 */
export interface LlmProbeHealthResult {
  ok: boolean
  status: 'healthy' | 'degraded' | 'unreachable'
  latencyMs: number
  endpoint?: string
  detail?: string
  checked: string[]
}

/**
 * 单模型 mini-chat 探活（不落会话/消息库）。
 * 发一句极短对话，收到任意文本/思考块即视为可用。
 */
export interface LlmProbeChatResult {
  ok: boolean
  status: 'healthy' | 'unreachable'
  modelId: string
  hubModelId: string
  latencyMs: number
  /** 截断预览（便于排障）；成功时可能为空串 */
  preview?: string
  detail?: string
  /** 探活失败时是否已将模型 enabled=false */
  disabled?: boolean
}

/** 批量探活结果 */
export interface LlmProbeChatBatchResult {
  results: LlmProbeChatResult[]
  disabledIds: string[]
}

/** Shell 命令权限策略（方案 C：白名单非空则须命中；黑名单始终拦截） */
export interface ShellPolicySettings {
  /** glob 规则，如 `git *`；非空时命令必须命中至少一条 */
  whitelist: string[]
  /** glob 规则，如 `sudo *`、`rm -rf *`；命中即拒绝 */
  blacklist: string[]
  /** false：强制 cwd=workspaceRoot；true：允许子目录但仍须落在根内 */
  allowCustomCwd: boolean
}

/** Shell 代理设置：url 非空时，shell::exec 等命令自动注入 HTTP(S)_PROXY 等环境变量走代理。 */
export interface ShellProxySettings {
  /** 代理地址，如 http://127.0.0.1:7890；传空字符串/缺省表示不使用代理 */
  url?: string
  /** 不走代理的主机，逗号分隔，如 localhost,127.0.0.1 */
  noProxy?: string
}

/** 全局工作区设置（agent-service 单例） */
export interface WorkspaceSettings {
  workspaceRoot: string
  shell: ShellPolicySettings
  /** shell 代理（可选；url 为空即关闭） */
  shellProxy?: ShellProxySettings
  updatedAt: string
}

export interface UpdateWorkspaceSettingsRequest {
  workspaceRoot?: string
  shell?: Partial<ShellPolicySettings>
  shellProxy?: Partial<ShellProxySettings>
}

// —— 工作流（ComfyUI API format 对齐）——

/** 边引用：[源节点 ID, 输出槽位] */
export type WorkflowLink = [string, number]

export type WorkflowInputValue =
  | string
  | number
  | boolean
  | null
  | WorkflowLink
  | WorkflowInputValue[]
  | { [key: string]: WorkflowInputValue }

export interface WorkflowNodeUiMeta {
  x: number
  y: number
}

export interface WorkflowNode {
  class_type: string
  inputs: Record<string, WorkflowInputValue>
  _meta?: {
    title?: string
    ui?: WorkflowNodeUiMeta
  }
}

/** ComfyUI API prompt：nodeId → 节点 */
export type WorkflowPrompt = Record<string, WorkflowNode>

export interface WorkflowResources {
  memoryMb?: number
  cpuShares?: number
  diskMb?: number
  timeoutSec?: number
  network?: 'allow' | 'deny'
  /** 动态引擎：全局并发上限。就绪节点在并发额度内逐个放行（排队）。缺省=同一层全并发（原静态语义）。 */
  maxConcurrent?: number
}

export type WorkflowRunStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'

/** cgroup=直接写 cgroup；systemd=用户瞬时 slice；degraded=仅目录/超时 */
export type WorkflowSandboxMode = 'cgroup' | 'systemd' | 'degraded'

export interface CreateWorkflowRunRequest {
  /** 必绑会话：Agent 节点对话写入该 session 的 memory/DB */
  sessionId: string
  prompt: WorkflowPrompt
  resources?: WorkflowResources
}

export interface ValidateWorkflowRequest {
  prompt: WorkflowPrompt
}

export interface ValidateWorkflowResult {
  ok: boolean
  order?: string[]
  errors?: string[]
}

export type WorkflowNodeRunStatus = 'pending' | 'running' | 'completed' | 'failed' | 'skipped'

export interface WorkflowNodeProgress {
  id: string
  classType: string
  status: WorkflowNodeRunStatus
  startedAt?: string
  endedAt?: string
  error?: string
}

export interface WorkflowRunSummary {
  id: string
  sessionId: string
  status: WorkflowRunStatus
  sandboxMode: WorkflowSandboxMode
  createdAt: string
  endedAt?: string
  error?: string
  /** Output 节点汇总值 */
  outputs?: Record<string, unknown>
  nodes?: WorkflowNodeProgress[]
  currentNodeId?: string
  progress?: { done: number; total: number }
}

/** GET /workflows/runs/:id/detail — 历史详情：Run + 图定义 + 绑定会话对话 */
export interface WorkflowRunDetail {
  run: WorkflowRunSummary
  /** 提交时的 prompt 图，用于分节点展示入参/脚本 */
  prompt: WorkflowPrompt
  sessionTitle?: string
  messages: SessionMessage[]
}

/** ComfyUI /object_info 对齐的节点目录条目 */
export type WorkflowObjectInfo = Record<string, Record<string, unknown>>

/** 已保存的工作流模板 */
export interface WorkflowTemplate {
  id: string
  name: string
  description: string
  prompt: WorkflowPrompt
  resources?: WorkflowResources
  createdAt: string
  updatedAt: string
}

export interface CreateWorkflowTemplateRequest {
  name: string
  description?: string
  prompt: WorkflowPrompt
  resources?: WorkflowResources
}

export interface UpdateWorkflowTemplateRequest {
  name?: string
  description?: string
  prompt?: WorkflowPrompt
  resources?: WorkflowResources
}

/** 模板可填入参槽位（入口节点字面量） */
export interface WorkflowFillSlot {
  key: string
  nodeId: string
  field: string
  classType: string
  valueType: 'string' | 'number' | 'boolean' | 'json'
  current: unknown
  label: string
}

/** POST /workflows/templates/:id/launch */
export interface LaunchWorkflowTemplateResult {
  session: Session
  template: WorkflowTemplate
  fillSlots: WorkflowFillSlot[]
}

export * from './turn-end.js'
