import type {
  LlmAuthStrategy,
  LlmMessage,
  LlmUserContent,
  LlmUserContentPart,
  LlmWireFormat,
} from '@waw/shared-types'

// wire 协议、认证策略与消息形状的唯一来源是 `@waw/shared-types`；
// 这里 re-export，调用方继续从 `@waw/llm-compat` 取（历史导入路径不变）。
export type { LlmAuthStrategy, LlmMessage, LlmUserContent, LlmUserContentPart, LlmWireFormat }

/**
 * 推理强度（与 shared-types 的 LlmReasoningEffort 取值逐项一致）。
 *
 * 此处保留本地常量而不是从 shared-types 取值：llm-compat 编译为 CommonJS，
 * 从 ESM 包取运行时值会引入 require(esm) 依赖；两边取值由
 * `test/reasoning-parity.test.ts` 守住。
 */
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

export interface LlmProviderPreset {
  id: string
  name: string
  websiteUrl: string
  apiKeyUrl?: string
  category?: string
  baseUrl: string
  defaultModel: string
  wireFormat: LlmWireFormat
  authStrategy: LlmAuthStrategy
  /** cc-switch apiKeyField 映射 */
  apiKeyField?: 'ANTHROPIC_AUTH_TOKEN' | 'ANTHROPIC_API_KEY'
  modelsUrl?: string
  isOfficial?: boolean
  icon?: string
  iconColor?: string
  /** 自托管：安装时必须由用户填写 Base URL，preset.baseUrl 仅作占位示例 */
  requiresBaseUrl?: boolean
}

/** 运行时供应商配置（Hub 持久化） */
export interface LlmProviderProfile {
  id: string
  name: string
  presetId?: string
  baseUrl: string
  /** 明文仅服务端使用；列表 API 脱敏 */
  apiKey?: string
  model: string
  wireFormat: LlmWireFormat
  authStrategy: LlmAuthStrategy
  /** 显式推理方言（`ReasoningDialect | 'auto'`）；缺省按 wire + host 推断。 */
  reasoningDialect?: string
  /** 模型级输出上限（tokens）；缺省按 wire 默认值。 */
  maxOutputTokens?: number
  /** 模型级推理总开关：false 时不向上游传任何推理/思考字段。 */
  reasoningEnabled?: boolean
  /** UI 强度 → 上游取值覆盖（按模型配置）。 */
  reasoningEffortMap?: Record<string, string>
  temperature: number
  websiteUrl?: string
  category?: string
  createdAt: string
  updatedAt: string
}

export interface LlmStreamText {
  type: 'text'
  text: string
}

export interface LlmStreamThinking {
  type: 'thinking'
  text: string
}

export interface LlmStreamToolCall {
  type: 'tool_call'
  tool: string
  args: unknown
  callId: string
}

/**
 * Provider-reported accounting for ONE request.
 *
 * Emitted at the end of a stream when the endpoint reports it; wire formats that
 * were never asked for usage simply never yield this item. `promptTokens` is the
 * real size of what the request carried — system prompt, tool schemas and
 * history together — which makes it the authoritative value for a context meter
 * and the calibration source for the char-based estimate.
 */
export interface LlmStreamUsage {
  type: 'usage'
  /** Input tokens, including cached input when the provider itemizes it. */
  promptTokens?: number
  /** Tokens generated for this turn (thinking included where the provider counts it). */
  completionTokens?: number
}

/**
 * How the stream ended.
 *
 * An `eof` finish means the wire never saw its protocol terminator: the socket
 * closed (a gateway cut, a proxy timeout, a truncated relay). That is not the
 * same as a model choosing to stop, and the distinction is what the run ledger
 * records so "the agent went quiet" can be diagnosed from data.
 */
export interface LlmStreamFinish {
  type: 'finish'
  /** The provider's own stop reason, when it sent one (`end_turn`, `tool_use`, `stop`, …). */
  stopReason?: string
  end: 'message_stop' | 'done' | 'completed' | 'eof'
  /**
   * The tool whose arguments were cut, when a call had to be dropped.
   *
   * Carried so the run loop can say WHICH call was malformed when it asks the
   * model to re-issue it — "your tool call was incomplete" alone was ignored by
   * the model that kept truncating the same one.
   */
  incompleteTool?: string
}

export type LlmStreamItem =
  LlmStreamText | LlmStreamThinking | LlmStreamToolCall | LlmStreamUsage | LlmStreamFinish

export interface LlmOpenAiTool {
  type: 'function'
  function: {
    name: string
    description?: string
    /** vLLM / OpenAI strict tool calling；wire 层会默认补 true */
    strict?: boolean
    parameters: Record<string, unknown>
  }
}

export interface LlmWireContext {
  profile: LlmProviderProfile
  messages: LlmMessage[]
  signal: AbortSignal
  tools?: LlmOpenAiTool[]
  /**
   * 显式 tool_choice；不传则按 messages 推断（执行类 → required，闲聊/tool 回喂 → auto）。
   * @see inferToolChoice
   */
  toolChoice?: 'auto' | 'required' | 'none'
  reasoningEffort?: LlmReasoningEffort
  systemPrompt?: string
  /**
   * 正文是否随 chunk 直播，而非挂起到回合结束。
   * 默认 false（agent-service 用挂起，把工具轮前的规划句收成 thinking）；
   * 终端/实时 UI 设为 true 时，最终正文逐 chunk 产出。
   */
  streamContent?: boolean
  /**
   * May a tool call whose arguments stopped inside an open string be CLOSED
   * rather than dropped? Called with the decoded tool name.
   *
   * Absent means "never": the safe default is to discard the round. The agent
   * passes an explicit allowlist of side-effect-free tools (plan metadata);
   * opening a half-written `shell::exec` command would run something the model
   * never finished writing.
   */
  repairTruncatedToolArgs?: (toolName: string) => boolean
}

export interface LlmWireAdapter {
  readonly wireFormat: LlmWireFormat
  stream(ctx: LlmWireContext): AsyncIterable<LlmStreamItem>
}

export interface ResolvedLlmEndpoint {
  url: string
  wireFormat: LlmWireFormat
}
