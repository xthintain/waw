import type { LlmWireFormat } from './types'

const CHAT_PATH = '/v1/chat/completions'
const MESSAGES_PATH = '/v1/messages'
const RESPONSES_PATH = '/v1/responses'

/** cc-switch apiFormat 字符串归一化 */
export function normalizeWireFormat(raw?: string | null): LlmWireFormat {
  switch (raw) {
    case 'openai_chat':
      return 'openai_chat'
    case 'openai_responses':
      return 'openai_responses'
    case 'gemini_native':
      return 'gemini_native'
    case 'anthropic':
    case 'anthropic_messages':
      return 'anthropic_messages'
    default:
      return 'openai_chat'
  }
}

function trimBase(url: string): string {
  return url.replace(/\/+$/, '')
}

/** 根据 wire 格式拼接完整请求 URL（借鉴 cc-switch rewrite_claude_transform_endpoint） */
export function buildUpstreamUrl(baseUrl: string, wireFormat: LlmWireFormat): string {
  const base = trimBase(baseUrl)
  switch (wireFormat) {
    case 'anthropic_messages':
      if (base.endsWith('/v1/messages')) return base
      if (base.endsWith('/anthropic')) return `${base}/v1/messages`
      if (base.endsWith('/v1')) return `${base}/messages`
      return `${base}${MESSAGES_PATH}`
    case 'openai_responses':
      if (base.endsWith('/v1/responses')) return base
      if (base.endsWith('/v1')) return `${base}/responses`
      return `${base}${RESPONSES_PATH}`
    case 'gemini_native':
      return base
    case 'openai_chat':
    default:
      if (base.endsWith('/v1/chat/completions')) return base
      if (base.endsWith('/v1')) return `${base}/chat/completions`
      return `${base}${CHAT_PATH}`
  }
}

/**
 * Raised when the upstream answers with a protocol the selected wire adapter cannot
 * read (e.g. Responses events on a chat.completions request). It is typed so callers
 * can react programmatically — the TUI retries with the counterpart format instead of
 * showing an empty turn.
 */
export class WireFormatMismatchError extends Error {
  readonly wireFormat: LlmWireFormat
  readonly tryInstead: LlmWireFormat

  constructor(wireFormat: LlmWireFormat, tryInstead: LlmWireFormat, detail: string) {
    super(
      `Upstream answered with ${tryInstead} events while wireFormat=${wireFormat}. ` +
        `Retry with wireFormat="${tryInstead}" (or fix the server route). ${detail}`,
    )
    this.name = 'WireFormatMismatchError'
    this.wireFormat = wireFormat
    this.tryInstead = tryInstead
  }
}

export function wireFormatSupported(wireFormat: LlmWireFormat): boolean {
  return (
    wireFormat === 'openai_chat' ||
    wireFormat === 'anthropic_messages' ||
    wireFormat === 'openai_responses'
  )
}

/** baseUrl 含 /anthropic 时强制 Anthropic Messages（与 openai_chat 路径不兼容） */
export function inferWireFormatFromBaseUrl(
  baseUrl: string,
  explicit?: string | null,
): LlmWireFormat {
  const base = trimBase(baseUrl).toLowerCase()
  if (base.endsWith('/anthropic') || base.includes('/anthropic/')) {
    return 'anthropic_messages'
  }
  if (explicit?.trim()) return normalizeWireFormat(explicit)
  return 'openai_chat'
}
