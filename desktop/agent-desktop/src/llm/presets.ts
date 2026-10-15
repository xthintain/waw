import type { ProviderPreset } from './types'

/** 固化自 packages/llm-compat presets（agent-desktop 不进根 workspace，不能直接 import）。 */
export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'openai-official',
    name: 'OpenAI Official',
    websiteUrl: 'https://platform.openai.com',
    category: 'official',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    wireFormat: 'openai_chat',
    authStrategy: 'bearer',
  },
  {
    id: 'claude-official',
    name: 'Claude Official',
    websiteUrl: 'https://www.anthropic.com',
    category: 'official',
    baseUrl: 'https://api.anthropic.com',
    defaultModel: 'claude-sonnet-4-20250514',
    wireFormat: 'anthropic_messages',
    authStrategy: 'anthropic',
  },
  {
    id: 'deepseek-chat',
    name: 'DeepSeek Chat',
    websiteUrl: 'https://platform.deepseek.com',
    category: 'cn_official',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    wireFormat: 'openai_chat',
    authStrategy: 'bearer',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    websiteUrl: 'https://platform.deepseek.com',
    category: 'cn_official',
    baseUrl: 'https://api.deepseek.com/anthropic',
    defaultModel: 'deepseek-chat',
    wireFormat: 'anthropic_messages',
    authStrategy: 'anthropic',
  },
  {
    id: 'kimi',
    name: 'Kimi',
    websiteUrl: 'https://platform.kimi.com',
    category: 'cn_official',
    baseUrl: 'https://api.moonshot.cn/anthropic',
    defaultModel: 'kimi-k2.7-code',
    wireFormat: 'anthropic_messages',
    authStrategy: 'anthropic',
  },
  {
    id: 'zhipu-glm',
    name: 'Zhipu GLM',
    websiteUrl: 'https://open.bigmodel.cn',
    category: 'cn_official',
    baseUrl: 'https://open.bigmodel.cn/api/anthropic',
    defaultModel: 'glm-4-plus',
    wireFormat: 'anthropic_messages',
    authStrategy: 'anthropic',
  },
  {
    id: 'minimax',
    name: 'MiniMax',
    websiteUrl: 'https://platform.minimaxi.com',
    category: 'cn_official',
    baseUrl: 'https://api.minimaxi.com/anthropic',
    defaultModel: 'MiniMax-M2.7',
    wireFormat: 'anthropic_messages',
    authStrategy: 'anthropic',
  },
  {
    id: 'doubao',
    name: 'Doubao',
    websiteUrl: 'https://www.volcengine.com/product/doubao',
    category: 'cn_official',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/compatible',
    defaultModel: 'doubao-pro-32k',
    wireFormat: 'openai_chat',
    authStrategy: 'bearer',
  },
  {
    id: 'siliconflow',
    name: 'SiliconFlow',
    websiteUrl: 'https://siliconflow.cn',
    apiKeyUrl: 'https://cloud.siliconflow.cn',
    category: 'aggregator',
    baseUrl: 'https://api.siliconflow.cn/v1',
    defaultModel: 'deepseek-ai/DeepSeek-V3',
    wireFormat: 'openai_chat',
    authStrategy: 'bearer',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    websiteUrl: 'https://openrouter.ai',
    apiKeyUrl: 'https://openrouter.ai/keys',
    category: 'aggregator',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'anthropic/claude-sonnet-4',
    wireFormat: 'openai_chat',
    authStrategy: 'bearer',
  },
  {
    id: 'openai-responses',
    name: 'OpenAI Responses',
    websiteUrl: 'https://platform.openai.com/docs/api-reference/responses',
    category: 'official',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    wireFormat: 'openai_responses',
    authStrategy: 'bearer',
  },
  {
    id: 'vllm',
    name: 'vLLM',
    websiteUrl: 'https://docs.vllm.ai',
    category: 'self_hosted',
    baseUrl: 'http://127.0.0.1:8000/v1',
    defaultModel: 'default',
    wireFormat: 'openai_chat',
    authStrategy: 'bearer',
    requiresBaseUrl: true,
  },
  {
    id: 'sglang',
    name: 'SGLang',
    websiteUrl: 'https://github.com/sgl-project/sglang',
    category: 'self_hosted',
    baseUrl: 'http://127.0.0.1:30000/v1',
    defaultModel: 'default',
    wireFormat: 'openai_chat',
    authStrategy: 'bearer',
    requiresBaseUrl: true,
  },
]

export function getPresetById(id: string): ProviderPreset | undefined {
  return PROVIDER_PRESETS.find((preset) => preset.id === id)
}

/** 用户常用提供商（可添加列表优先展示）；其余归入「其他」。 */
export const COMMON_PRESET_IDS = [
  'openai-official',
  'claude-official',
  'deepseek-chat',
  'kimi',
  'siliconflow',
] as const

export const CATALOG_PAGE_SIZE = 5

export function isCommonPreset(id: string): boolean {
  return (COMMON_PRESET_IDS as readonly string[]).includes(id)
}

/** 可添加列表排序：常用在前，其余按原预设顺序。 */
export function sortPresetsForCatalog(presets: ProviderPreset[]): ProviderPreset[] {
  const commonRank = new Map<string, number>(COMMON_PRESET_IDS.map((id, index) => [id, index]))
  return [...presets].sort((a, b) => {
    const aCommon = commonRank.has(a.id)
    const bCommon = commonRank.has(b.id)
    if (aCommon && bCommon) return (commonRank.get(a.id) ?? 0) - (commonRank.get(b.id) ?? 0)
    if (aCommon !== bCommon) return aCommon ? -1 : 1
    return (
      PROVIDER_PRESETS.findIndex((item) => item.id === a.id) -
      PROVIDER_PRESETS.findIndex((item) => item.id === b.id)
    )
  })
}

export const WIRE_OPTIONS = [
  { value: 'openai_chat', label: 'OpenAI Chat' },
  { value: 'anthropic_messages', label: 'Anthropic Messages' },
  { value: 'openai_responses', label: 'OpenAI Responses' },
] as const

export const AUTH_OPTIONS = [
  { value: 'bearer', label: 'Bearer' },
  { value: 'anthropic', label: 'Anthropic' },
] as const

/** 各厂商推理强度去重合集（见 types.ReasoningEffort 注释）。 */
export const REASONING_OPTIONS = [
  { value: 'off', label: '关' },
  { value: 'none', label: 'none' },
  { value: 'minimal', label: 'minimal' },
  { value: 'low', label: 'low' },
  { value: 'medium', label: 'medium' },
  { value: 'high', label: 'high' },
  { value: 'xhigh', label: 'xhigh' },
  { value: 'max', label: 'max' },
] as const

export function wireLabel(wire: string): string {
  return WIRE_OPTIONS.find((item) => item.value === wire)?.label ?? wire
}

export function categoryLabel(category?: string): string {
  if (category === 'official') return '官方'
  if (category === 'cn_official') return '国内'
  if (category === 'aggregator') return '聚合'
  if (category === 'self_hosted') return '自托管'
  if (category === 'third_party') return '第三方'
  return '其他'
}
