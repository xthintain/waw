// LLM Hub（供应商 / 模型 / 探测）契约。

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
