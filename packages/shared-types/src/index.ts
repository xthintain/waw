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

/** HITL 等待态：普通提问，或 Shell 黑名单越权审批。 */
export interface PendingHitl {
  callId: string
  prompt: string
  kind?: 'prompt' | 'shell_approval'
  shell?: { command: string; matchedRule: string }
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
      /** 缺省等同 prompt（human_input）；shell_approval 为黑名单越权确认 */
      kind?: 'prompt' | 'shell_approval'
      shell?: { command: string; matchedRule: string }
    }
  | { type: 'done'; requestId: string }
  | { type: 'error'; message: string; requestId: string }
  | {
      type: 'interrupted'
      requestId: string
      sessionId: string
      reason: 'user_interrupt' | 'disconnect' | 'client_abort'
    }
  | {
      type: 'memory_sync'
      sessionId: string
      messages: SessionMessage[]
      checkpoint: CheckpointSummary | null
      /** 会话元数据（模型默认推理、Git 分支等） */
      sessionMeta?: SessionRuntimeMeta
    }
  | {
      type: 'run_started'
      requestId: string
      startedAt: string
    }
  | {
      type: 'context_stats'
      requestId: string
      usedTokens: number
      limitTokens: number
      thresholdTokens: number
      compressed: boolean
    }
  | {
      type: 'run_timing'
      requestId: string
      elapsedMs: number
      endedAt: string
    }

/** 推理强度（上游不支持时忽略） */
export type LlmReasoningEffort = 'off' | 'low' | 'medium' | 'high'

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
    }
  | { type: 'interrupt'; requestId: string }
  | { type: 'hitl_response'; callId: string; response: string }
  | { type: 'sync'; sessionId: string }
  | { type: 'resume'; sessionId: string; requestId?: string }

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
}

/** sync / 对话页展示用会话运行时元数据 */
export interface SessionRuntimeMeta {
  activeModelId?: string
  reasoningEffort?: LlmReasoningEffort
  defaultReasoningEffort?: LlmReasoningEffort
  supportedReasoningEfforts?: LlmReasoningEffort[]
  gitBranch?: string
  gitRemote?: string
  /** 当前会话上下文用量（sync 时按 memory 估算，run 中由 context_stats 刷新） */
  usedTokens?: number
  limitTokens?: number
  thresholdTokens?: number
  compressed?: boolean
}

export interface Agent {
  id: string
  userId: string
  name: string
  model: string
  tools: string[]
  createdAt: string
}

/** 插件 Hub 聚合类型：MCP server / Skill / 通用 Plugin 包 */
export type PluginKind = 'mcp' | 'skill' | 'plugin'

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
}

export interface SkillHubConfig {
  /** skill 目录或标识符（如 .cursor/skills/xxx/SKILL.md） */
  path: string
  host?: 'cursor' | 'claude' | 'codex' | 'kimi' | string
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
}

export interface CallToolResult {
  content: Array<{ type: 'text'; text: string } | { type: 'json'; json: unknown }>
  isError?: boolean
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

/** Hub 模型条目（归属单一供应商） */
export interface LlmModelEntry {
  id: string
  providerId: string
  modelId: string
  label?: string
  active: boolean
  /** 模型上下文窗口（tokens） */
  contextTokens: number
  /** 超过此估算 tokens 时触发自动压缩 */
  compressThresholdTokens: number
  supportedReasoningEfforts: LlmReasoningEffort[]
  defaultReasoningEffort: LlmReasoningEffort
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
  contextTokens?: number
  compressThresholdTokens?: number
  supportedReasoningEfforts?: LlmReasoningEffort[]
  defaultReasoningEffort?: LlmReasoningEffort
}

export interface UpdateLlmModelRequest {
  label?: string
  contextTokens?: number
  compressThresholdTokens?: number
  supportedReasoningEfforts?: LlmReasoningEffort[]
  defaultReasoningEffort?: LlmReasoningEffort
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
}

export interface InstallLlmFromPresetResult {
  provider: LlmProviderEntry
  model: LlmModelEntry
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

/** 全局工作区设置（agent-service 单例） */
export interface WorkspaceSettings {
  workspaceRoot: string
  shell: ShellPolicySettings
  updatedAt: string
}

export interface UpdateWorkspaceSettingsRequest {
  workspaceRoot?: string
  shell?: Partial<ShellPolicySettings>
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
