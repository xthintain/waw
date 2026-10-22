import { importCcSwitchClaudePreset, type CcSwitchClaudePresetLike } from './preset-from-cc-switch'
import type { LlmProviderPreset } from './types'

/** 精选 cc-switch 预设 + agent 专用 OpenAI Chat 变体（来源见 README） */
const RAW: CcSwitchClaudePresetLike[] = [
  {
    name: 'OpenAI Official',
    websiteUrl: 'https://platform.openai.com',
    isOfficial: true,
    category: 'official',
    settingsConfig: {
      env: {
        ANTHROPIC_BASE_URL: 'https://api.openai.com/v1',
        ANTHROPIC_MODEL: 'gpt-4o-mini',
      },
      api_format: 'openai_chat',
    },
    apiFormat: 'openai_chat',
    icon: 'openai',
    iconColor: '#000000',
  },
  {
    name: 'DeepSeek Chat',
    websiteUrl: 'https://platform.deepseek.com',
    category: 'cn_official',
    settingsConfig: {
      env: {
        ANTHROPIC_BASE_URL: 'https://api.deepseek.com/v1',
        ANTHROPIC_MODEL: 'deepseek-chat',
      },
      api_format: 'openai_chat',
    },
    apiFormat: 'openai_chat',
    modelsUrl: 'https://api.deepseek.com/models',
    icon: 'deepseek',
    iconColor: '#1E88E5',
  },
  {
    name: 'DeepSeek',
    websiteUrl: 'https://platform.deepseek.com',
    category: 'cn_official',
    settingsConfig: {
      env: {
        ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
        ANTHROPIC_MODEL: 'deepseek-chat',
      },
    },
    modelsUrl: 'https://api.deepseek.com/models',
    icon: 'deepseek',
    iconColor: '#1E88E5',
  },
  {
    name: 'Kimi',
    websiteUrl: 'https://platform.kimi.com',
    category: 'cn_official',
    settingsConfig: {
      env: {
        ANTHROPIC_BASE_URL: 'https://api.moonshot.cn/anthropic',
        ANTHROPIC_MODEL: 'kimi-k2.7-code',
      },
    },
    icon: 'kimi',
    iconColor: '#6366F1',
  },
  {
    name: 'SiliconFlow',
    websiteUrl: 'https://siliconflow.cn',
    apiKeyUrl: 'https://cloud.siliconflow.cn',
    category: 'aggregator',
    settingsConfig: {
      env: {
        ANTHROPIC_BASE_URL: 'https://api.siliconflow.cn/v1',
        ANTHROPIC_MODEL: 'deepseek-ai/DeepSeek-V3',
      },
      api_format: 'openai_chat',
    },
    apiFormat: 'openai_chat',
    icon: 'siliconflow',
    iconColor: '#6E29F6',
  },
  {
    name: 'SiliconFlow en',
    websiteUrl: 'https://siliconflow.com',
    category: 'aggregator',
    settingsConfig: {
      env: {
        ANTHROPIC_BASE_URL: 'https://api.siliconflow.com/v1',
        ANTHROPIC_MODEL: 'deepseek-ai/DeepSeek-V3',
      },
      api_format: 'openai_chat',
    },
    apiFormat: 'openai_chat',
    icon: 'siliconflow',
  },
  {
    name: 'OpenRouter',
    websiteUrl: 'https://openrouter.ai',
    apiKeyUrl: 'https://openrouter.ai/keys',
    category: 'aggregator',
    settingsConfig: {
      env: {
        ANTHROPIC_BASE_URL: 'https://openrouter.ai/api/v1',
        ANTHROPIC_MODEL: 'anthropic/claude-sonnet-4',
      },
      api_format: 'openai_chat',
    },
    apiFormat: 'openai_chat',
    icon: 'openrouter',
    iconColor: '#6566F1',
  },
  {
    name: 'Zhipu GLM',
    websiteUrl: 'https://open.bigmodel.cn',
    category: 'cn_official',
    settingsConfig: {
      env: {
        ANTHROPIC_BASE_URL: 'https://open.bigmodel.cn/api/anthropic',
        ANTHROPIC_MODEL: 'glm-4-plus',
      },
    },
    icon: 'zhipu',
    iconColor: '#0F62FE',
  },
  {
    name: 'Claude Official',
    websiteUrl: 'https://www.anthropic.com',
    isOfficial: true,
    category: 'official',
    settingsConfig: {
      env: {
        ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
        ANTHROPIC_MODEL: 'claude-sonnet-4-20250514',
      },
    },
    icon: 'anthropic',
    iconColor: '#D4915D',
  },
  {
    name: 'MiniMax',
    websiteUrl: 'https://platform.minimaxi.com',
    category: 'cn_official',
    settingsConfig: {
      env: {
        ANTHROPIC_BASE_URL: 'https://api.minimaxi.com/anthropic',
        ANTHROPIC_MODEL: 'MiniMax-M2.7',
      },
    },
    icon: 'minimax',
    iconColor: '#FF6B35',
  },
  {
    name: 'Doubao',
    websiteUrl: 'https://www.volcengine.com/product/doubao',
    category: 'cn_official',
    settingsConfig: {
      env: {
        ANTHROPIC_BASE_URL: 'https://ark.cn-beijing.volces.com/api/compatible',
        ANTHROPIC_MODEL: 'doubao-pro-32k',
      },
      api_format: 'openai_chat',
    },
    apiFormat: 'openai_chat',
    icon: 'doubao',
    iconColor: '#3370FF',
  },
  {
    name: 'OpenAI Responses',
    websiteUrl: 'https://platform.openai.com/docs/api-reference/responses',
    isOfficial: true,
    category: 'official',
    settingsConfig: {
      env: {
        ANTHROPIC_BASE_URL: 'https://api.openai.com/v1',
        ANTHROPIC_MODEL: 'gpt-4o-mini',
      },
      api_format: 'openai_responses',
    },
    apiFormat: 'openai_responses',
    icon: 'openai',
    iconColor: '#000000',
  },
  {
    name: 'GitHub Copilot',
    websiteUrl: 'https://github.com/features/copilot',
    category: 'third_party',
    settingsConfig: {
      env: {
        ANTHROPIC_BASE_URL: 'https://api.githubcopilot.com',
        ANTHROPIC_MODEL: 'gpt-4o',
      },
      api_format: 'openai_responses',
    },
    apiFormat: 'openai_responses',
    icon: 'githubcopilot',
    iconColor: '#000000',
  },
  {
    name: 'vLLM',
    websiteUrl: 'https://docs.vllm.ai',
    category: 'self_hosted',
    requiresBaseUrl: true,
    settingsConfig: {
      env: {
        // 仅作占位示例；安装时必须改成你的 OpenAI 兼容入口
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8000/v1',
        ANTHROPIC_MODEL: 'default',
      },
      api_format: 'openai_chat',
    },
    apiFormat: 'openai_chat',
    icon: 'vllm',
    iconColor: '#19C37D',
  },
  {
    name: 'SGLang',
    websiteUrl: 'https://github.com/sgl-project/sglang',
    category: 'self_hosted',
    requiresBaseUrl: true,
    settingsConfig: {
      env: {
        // 仅作占位示例；安装时必须改成你的 OpenAI 兼容入口
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:30000/v1',
        ANTHROPIC_MODEL: 'default',
      },
      api_format: 'openai_chat',
    },
    apiFormat: 'openai_chat',
    icon: 'sglang',
    iconColor: '#F97316',
  },
]

export const LLM_PROVIDER_PRESETS: LlmProviderPreset[] = RAW.map(importCcSwitchClaudePreset)

export function getPresetById(id: string): LlmProviderPreset | undefined {
  return LLM_PROVIDER_PRESETS.find((p) => p.id === id)
}
