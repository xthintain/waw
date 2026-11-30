export type WireFormat = 'openai_chat' | 'anthropic_messages' | 'openai_responses'

export type AuthStrategy = 'anthropic' | 'bearer'

/**
 * 推理强度（桌面 Hub 选用集）。
 * 去重自各厂商：
 * - off：本壳「关」（不传/禁用思考）
 * - none：OpenAI gpt-5.1 / DeepSeek 关闭思考
 * - minimal：OpenAI GPT-5
 * - low / medium / high：OpenAI / Claude 预算档 / 通用
 * - xhigh：OpenAI（gpt-5.1-codex-max 等）
 * - max：DeepSeek / OpenAI 更高档
 */
export type ReasoningEffort =
  'off' | 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/**
 * 推理强度方言：UI 的 off/none/minimal/low/medium/high/xhigh/max 如何落到上游字段。
 * auto = 按 wire + baseUrl/preset 推断（对齐 llm-compat）。
 */
export type ReasoningDialect =
  | 'auto'
  | 'openai_chat'
  | 'openai_chat_deepseek'
  | 'openai_chat_sglang'
  | 'openai_responses'
  | 'anthropic_claude'
  | 'anthropic_deepseek'
  | 'noop'

export type DesktopProvider = {
  id: string
  name: string
  presetId?: string
  baseUrl: string
  apiKey: string
  wireFormat: WireFormat
  authStrategy: AuthStrategy
  /** 采样温度；未设置时留空，不向请求注入默认值 */
  temperature?: number
  websiteUrl?: string
  category?: string
  createdAt: string
  updatedAt: string
}

/** 多模态能力（缺省全开） */
export type ModelCapabilities = {
  /** 文本对话 */
  chat: boolean
  /** 图像理解（输入图片） */
  vision: boolean
  /** 图片生成 */
  imageGeneration: boolean
}

export const DEFAULT_MODEL_CAPABILITIES: ModelCapabilities = {
  chat: true,
  vision: true,
  imageGeneration: true,
}

export const MODEL_CAPABILITY_OPTIONS: Array<{
  key: keyof ModelCapabilities
  label: string
  note: string
}> = [
  { key: 'chat', label: '对话', note: '文本对话与工具调用' },
  { key: 'vision', label: '图像', note: '理解输入图片 / Vision' },
  { key: 'imageGeneration', label: '图片生成', note: '生成或编辑图片' },
]

export type DesktopModel = {
  id: string
  providerId: string
  /** 请求上游时使用的模型名 */
  modelId: string
  /** 对话页展示给用户的名称 */
  label: string
  /** 是否在对话页可选 */
  enabled: boolean
  /**
   * 同一提供商内的启用顺序（升序）。
   *
   * 只对 enabled 的模型有意义：对话页的模型选择器按它排，而不是按发现时间，
   * 所以「先启用哪个」是用户指定的，不是同步顺序的副产品。
   */
  order: number
  /**
   * 模型来自哪里。
   *
   * `upstream` = 从上游模型列表同步进来的，上游不再提供时可以被清理；
   * `manual` = 手动添加或安装预设时带来的，上游列表里没有也永远保留
   * （自建网关、别名模型、私有部署都走这条路）。
   */
  origin: ModelOrigin
  /** 多模态能力 */
  capabilities: ModelCapabilities
  contextTokens: number
  compressThresholdTokens: number
  maxOutputTokens: number
  /** 总开关：关则不传推理参数 */
  reasoningEnabled: boolean
  reasoningDialect: ReasoningDialect
  supportedReasoningEfforts: ReasoningEffort[]
  defaultReasoningEffort: ReasoningEffort
  /**
   * UI 强度 → 上游取值覆盖（如 DeepSeek high→max）。
   * 未填则使用方言默认映射。
   */
  reasoningEffortMap: Partial<Record<Exclude<ReasoningEffort, 'off' | 'none'>, string>>
  createdAt: string
  updatedAt: string
}

export type DesktopLlmHub = {
  version: 1
  providers: DesktopProvider[]
  models: DesktopModel[]
  activeModelId: string | null
}

export type ModelOrigin = 'upstream' | 'manual'

export type ProviderPreset = {
  id: string
  name: string
  websiteUrl: string
  apiKeyUrl?: string
  category?: string
  baseUrl: string
  defaultModel: string
  wireFormat: WireFormat
  authStrategy: AuthStrategy
  requiresBaseUrl?: boolean
}

export type InstallFromPresetInput = {
  presetId: string
  apiKey?: string
  name?: string
  baseUrl?: string
  modelId?: string
  temperature?: number
}

export type InstallCustomInput = {
  name: string
  baseUrl: string
  apiKey?: string
  wireFormat: WireFormat
  authStrategy: AuthStrategy
  temperature?: number
  initialModelId?: string
}

export type UpdateProviderInput = {
  name?: string
  baseUrl?: string
  apiKey?: string
  wireFormat?: WireFormat
  authStrategy?: AuthStrategy
  /** 传 `null` 清除已保存的温度（留空=上游默认） */
  temperature?: number | null
}

export type AddModelInput = {
  providerId: string
  modelId: string
  label?: string
  enabled?: boolean
  /** 省略时排在该提供商末尾 */
  order?: number
  /** 省略时为 manual */
  origin?: ModelOrigin
  capabilities?: Partial<ModelCapabilities>
  contextTokens?: number
  compressThresholdTokens?: number
  maxOutputTokens?: number
  reasoningEnabled?: boolean
  reasoningDialect?: ReasoningDialect
  supportedReasoningEfforts?: ReasoningEffort[]
  defaultReasoningEffort?: ReasoningEffort
  reasoningEffortMap?: DesktopModel['reasoningEffortMap']
}

export type UpdateModelInput = {
  label?: string
  modelId?: string
  enabled?: boolean
  order?: number
  capabilities?: Partial<ModelCapabilities>
  contextTokens?: number
  compressThresholdTokens?: number
  maxOutputTokens?: number
  reasoningEnabled?: boolean
  reasoningDialect?: ReasoningDialect
  supportedReasoningEfforts?: ReasoningEffort[]
  defaultReasoningEffort?: ReasoningEffort
  reasoningEffortMap?: DesktopModel['reasoningEffortMap']
}
