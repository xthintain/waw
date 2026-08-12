import type { LlmAuthStrategy, LlmProviderProfile } from './types'

/** 构建上游请求头（移植 cc-switch proxy/providers/auth.rs + claude.rs get_auth_headers） */
export function buildAuthHeaders(
  strategy: LlmAuthStrategy,
  apiKey: string,
  extra?: Record<string, string>,
): Record<string, string> {
  const headers: Record<string, string> = { ...extra }
  switch (strategy) {
    case 'anthropic':
      headers['x-api-key'] = apiKey
      headers['anthropic-version'] = '2023-06-01'
      break
    case 'bearer':
    case 'claude_auth':
      headers.authorization = `Bearer ${apiKey}`
      break
    case 'google':
      headers['x-goog-api-key'] = apiKey
      break
    case 'google_oauth':
      headers.authorization = `Bearer ${apiKey}`
      headers['x-goog-api-client'] = 'GeminiCLI/1.0'
      break
    default:
      headers.authorization = `Bearer ${apiKey}`
  }
  return headers
}

/** 从 cc-switch 预设字段推断认证策略 */
export function inferAuthStrategy(input: {
  wireFormat: string
  apiKeyField?: string
  baseUrl: string
}): LlmAuthStrategy {
  if (input.apiKeyField === 'ANTHROPIC_API_KEY') {
    return 'anthropic'
  }
  const host = input.baseUrl.toLowerCase()
  if (host.includes('generativelanguage.googleapis.com')) {
    return 'google'
  }
  if (input.wireFormat === 'anthropic_messages' || input.wireFormat === 'anthropic') {
    if (host.includes('openrouter.ai') || host.includes('siliconflow')) {
      return 'bearer'
    }
    return 'anthropic'
  }
  return 'bearer'
}

export function maskApiKey(key?: string): string | undefined {
  if (!key) return undefined
  if (key.length <= 8) return '***'
  return `${key.slice(0, 4)}...${key.slice(-4)}`
}

export function profileHasKey(profile: LlmProviderProfile): boolean {
  return Boolean(profile.apiKey?.trim())
}
