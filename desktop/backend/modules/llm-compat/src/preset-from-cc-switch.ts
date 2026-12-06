/**
 * 将 cc-switch Claude 预设（settingsConfig.env）归一化为 agent LlmProviderPreset。
 * 参考：cc-switch 的 src/config/claudeProviderPresets.ts
 * （https://github.com/farion1231/cc-switch）
 */
import { inferAuthStrategy } from './auth'
import { inferWireFormatFromBaseUrl } from './endpoint'
import type { LlmProviderPreset } from './types'

export interface CcSwitchClaudePresetLike {
  name: string
  websiteUrl: string
  apiKeyUrl?: string
  category?: string
  settingsConfig: {
    env?: Record<string, string>
    api_format?: string
  }
  apiFormat?: string
  apiKeyField?: 'ANTHROPIC_AUTH_TOKEN' | 'ANTHROPIC_API_KEY'
  modelsUrl?: string
  isOfficial?: boolean
  icon?: string
  iconColor?: string
  /** 自托管：安装时必须填写真实 Base URL */
  requiresBaseUrl?: boolean
}

export function presetIdFromName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}

export function importCcSwitchClaudePreset(raw: CcSwitchClaudePresetLike): LlmProviderPreset {
  const env = raw.settingsConfig.env ?? {}
  const baseUrl = env.ANTHROPIC_BASE_URL?.trim() || 'https://api.openai.com/v1'
  const defaultModel =
    env.ANTHROPIC_MODEL?.trim() || env.ANTHROPIC_DEFAULT_SONNET_MODEL?.trim() || 'gpt-4o-mini'
  const wireFormat = inferWireFormatFromBaseUrl(
    baseUrl,
    raw.apiFormat ?? raw.settingsConfig.api_format,
  )
  const authStrategy = inferAuthStrategy({
    wireFormat,
    apiKeyField: raw.apiKeyField,
    baseUrl,
  })

  return {
    id: presetIdFromName(raw.name),
    name: raw.name,
    websiteUrl: raw.websiteUrl,
    apiKeyUrl: raw.apiKeyUrl,
    category: raw.category,
    baseUrl,
    defaultModel,
    wireFormat,
    authStrategy,
    apiKeyField: raw.apiKeyField,
    modelsUrl: raw.modelsUrl,
    isOfficial: raw.isOfficial,
    icon: raw.icon,
    iconColor: raw.iconColor,
    requiresBaseUrl: raw.requiresBaseUrl,
  }
}
