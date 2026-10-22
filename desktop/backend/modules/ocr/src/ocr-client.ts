// OpenAI-compatible vision OCR：每次新对话；固定关闭 thinking。
import { readFileSync } from 'node:fs'
import { extname } from 'node:path'
import { resolveOcrMaxTokens } from './ocr-max-tokens'
import type { OcrSettings } from './ocr-settings'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('ocr-client', 'llm', 'basic')

export type OcrChatMessage = {
  role: 'user'
  content: Array<
    | { type: 'text'; text: string }
    | { type: 'image_url'; image_url: { url: string; detail?: string } }
  >
}

export type OcrChatCompletionBody = {
  model: string
  temperature: number
  max_tokens: number
  chat_template_kwargs: { enable_thinking: false }
  messages: OcrChatMessage[]
}

export type OcrCompletionResult = {
  text: string
  reasoning: string | null
  model: string
  maxTokens: number
  usage: {
    promptTokens?: number
    completionTokens?: number
    totalTokens?: number
  }
  finishReason?: string
  rawMessageKeys: string[]
}

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
}

export function mimeForImagePath(path: string): string {
  return MIME_BY_EXT[extname(path).toLowerCase()] ?? 'application/octet-stream'
}

export function encodeImageAsDataUrl(imagePath: string): string {
  const buf = readFileSync(imagePath)
  const mime = mimeForImagePath(imagePath)
  return `data:${mime};base64,${buf.toString('base64')}`
}

/** 构建单轮 OCR 请求体：无历史；强制 enable_thinking=false；max_tokens=模型上下文。 */
export function buildOcrChatCompletionBody(opts: {
  model: string
  dataUrl: string
  prompt: string
  maxTokensFallback: number
  detail?: string
}): OcrChatCompletionBody {
  const max_tokens = resolveOcrMaxTokens(opts.model, opts.maxTokensFallback)
  return {
    model: opts.model,
    temperature: 0,
    max_tokens,
    chat_template_kwargs: { enable_thinking: false },
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: opts.prompt },
          {
            type: 'image_url',
            image_url: {
              url: opts.dataUrl,
              detail: opts.detail ?? 'auto',
            },
          },
        ],
      },
    ],
  }
}

/** 请求摘要（不含 base64）供 SQLite 审计。 */
export function summarizeOcrRequest(body: OcrChatCompletionBody): Record<string, unknown> {
  return {
    model: body.model,
    temperature: body.temperature,
    max_tokens: body.max_tokens,
    chat_template_kwargs: body.chat_template_kwargs,
    messageCount: body.messages.length,
    promptPreview: (() => {
      const first = body.messages[0]?.content.find((c) => c.type === 'text')
      return first && first.type === 'text' ? first.text.slice(0, 240) : ''
    })(),
    hasImage: body.messages.some((m) => m.content.some((c) => c.type === 'image_url')),
  }
}

function extractTextContent(content: unknown): string {
  if (typeof content === 'string') return content.trim()
  if (Array.isArray(content)) {
    const parts: string[] = []
    for (const item of content) {
      if (item && typeof item === 'object' && (item as { type?: string }).type === 'text') {
        const t = (item as { text?: unknown }).text
        if (typeof t === 'string') parts.push(t)
      }
    }
    return parts.join('\n').trim()
  }
  return ''
}

export function parseOcrCompletionPayload(
  payload: unknown,
  model: string,
  maxTokens: number,
): OcrCompletionResult {
  if (!payload || typeof payload !== 'object') {
    throw new Error('OCR response was not a JSON object')
  }
  const root = payload as Record<string, unknown>
  if (root.error) {
    throw new Error(`OCR API error: ${JSON.stringify(root.error)}`)
  }
  const choices = root.choices
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new Error('OCR response missing choices')
  }
  const choice0 = choices[0] as Record<string, unknown>
  const message = (choice0.message ?? {}) as Record<string, unknown>
  const text = extractTextContent(message.content)
  const reasoningRaw = message.reasoning ?? message.reasoning_content
  const reasoning = typeof reasoningRaw === 'string' && reasoningRaw.trim() ? reasoningRaw : null
  const usage = (root.usage ?? {}) as Record<string, unknown>
  return {
    text,
    reasoning,
    model,
    maxTokens,
    usage: {
      promptTokens: typeof usage.prompt_tokens === 'number' ? usage.prompt_tokens : undefined,
      completionTokens:
        typeof usage.completion_tokens === 'number' ? usage.completion_tokens : undefined,
      totalTokens: typeof usage.total_tokens === 'number' ? usage.total_tokens : undefined,
    },
    finishReason: typeof choice0.finish_reason === 'string' ? choice0.finish_reason : undefined,
    rawMessageKeys: Object.keys(message).sort(),
  }
}

export async function callOcrChatCompletion(opts: {
  settings: OcrSettings
  body: OcrChatCompletionBody
  signal?: AbortSignal
  fetchImpl?: typeof fetch
}): Promise<OcrCompletionResult> {
  const startedAt = Date.now()
  log.info({ model: opts.body.model, maxTokens: opts.body.max_tokens }, 'ocr chat completion start')
  const fetchFn = opts.fetchImpl ?? fetch
  const ctrl = new AbortController()
  const onAbort = () => ctrl.abort()
  opts.signal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => ctrl.abort(), opts.settings.timeoutMs)
  try {
    const res = await fetchFn(`${opts.settings.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${opts.settings.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(opts.body),
      signal: ctrl.signal,
    })
    const rawText = await res.text()
    let json: unknown
    try {
      json = JSON.parse(rawText) as unknown
    } catch {
      const err = `OCR API returned non-JSON (HTTP ${res.status}): ${rawText.slice(0, 300)}`
      log.error({ model: opts.body.model, err }, 'ocr chat completion failed')
      throw new Error(err)
    }
    if (!res.ok) {
      const err = `OCR API HTTP ${res.status}: ${rawText.slice(0, 500)}`
      log.error({ model: opts.body.model, status: res.status, err }, 'ocr chat completion failed')
      throw new Error(err)
    }
    const result = parseOcrCompletionPayload(json, opts.body.model, opts.body.max_tokens)
    log.info(
      { model: opts.body.model, ms: Date.now() - startedAt, totalTokens: result.usage.totalTokens },
      'ocr chat completion done',
    )
    return result
  } finally {
    clearTimeout(timer)
    opts.signal?.removeEventListener('abort', onAbort)
  }
}
