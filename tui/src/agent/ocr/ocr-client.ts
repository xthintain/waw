/**
 * OpenAI-compatible vision OCR: one request, no history.
 *
 * Ported from the web runtime's `ocr-client`, minus what a single-user program
 * does not need (the Hub lookup, the SQLite conversation log). What is kept is
 * the part that was hard-won: the request names `enable_thinking: false`
 * explicitly, because a provider that defaults it on spends the whole output
 * budget on reasoning and returns no text; and the response parser tolerates both
 * `content: string` and `content: [{type:'text'}]`, because both shapes are in
 * the wild under the same "OpenAI-compatible" label.
 */
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import type { OcrSettings } from './ocr-settings.js'

export interface OcrResult {
  text: string
  model: string
  maxTokens: number
  usage: { promptTokens?: number; totalTokens?: number }
  finishReason?: string
  /** Set when the provider answered with reasoning despite being told not to. */
  warning?: string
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

/**
 * The image type, from its own bytes where possible.
 *
 * Extensions lie (a `.png` that is really a JPEG is common enough after a
 * screenshot re-save), and a wrong mime makes the provider reject the request
 * with a message about the model rather than the file.
 */
export function sniffImageMime(buf: Buffer): string | null {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return 'image/png'
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg'
  if (buf.length >= 6 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return 'image/gif'
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp'
  }
  if (buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d) return 'image/bmp'
  return null
}

/** A data URL, or an error naming the file rather than the model. */
export async function imageDataUrl(path: string): Promise<string> {
  const buf = await readFile(path)
  const mime = sniffImageMime(buf) ?? MIME_BY_EXT[extname(path).toLowerCase()]
  if (!mime) throw new Error(`not a recognizable image: ${path}`)
  return `data:${mime};base64,${buf.toString('base64')}`
}

function extractText(content: unknown): string {
  if (typeof content === 'string') return content.trim()
  if (Array.isArray(content)) {
    const parts: string[] = []
    for (const item of content) {
      if (item && typeof item === 'object' && (item as { type?: string }).type === 'text') {
        const text = (item as { text?: unknown }).text
        if (typeof text === 'string') parts.push(text)
      }
    }
    return parts.join('\n').trim()
  }
  return ''
}

export async function callOcr(input: {
  settings: OcrSettings
  imagePath: string
  prompt: string
  model: string
  detail?: string
  signal?: AbortSignal
  fetchImpl?: typeof fetch
}): Promise<OcrResult> {
  const dataUrl = await imageDataUrl(input.imagePath)
  const body = {
    model: input.model,
    temperature: 0,
    max_tokens: input.settings.maxTokensFallback,
    chat_template_kwargs: { enable_thinking: false },
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: input.prompt },
          { type: 'image_url', image_url: { url: dataUrl, detail: input.detail ?? 'auto' } },
        ],
      },
    ],
  }

  const ctrl = new AbortController()
  const onAbort = () => ctrl.abort()
  input.signal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => ctrl.abort(), input.settings.timeoutMs)
  try {
    const res = await (input.fetchImpl ?? fetch)(`${input.settings.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${input.settings.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    })
    const raw = await res.text()
    let parsed: unknown
    try {
      parsed = JSON.parse(raw) as unknown
    } catch {
      throw new Error(`OCR API returned non-JSON (HTTP ${res.status}): ${raw.slice(0, 300)}`)
    }
    if (!res.ok) throw new Error(`OCR API HTTP ${res.status}: ${raw.slice(0, 500)}`)

    const root = parsed as Record<string, unknown>
    if (root.error) throw new Error(`OCR API error: ${JSON.stringify(root.error)}`)
    const choices = root.choices
    if (!Array.isArray(choices) || choices.length === 0) {
      throw new Error('OCR response missing choices')
    }
    const choice = choices[0] as Record<string, unknown>
    const message = (choice.message ?? {}) as Record<string, unknown>
    const usage = (root.usage ?? {}) as Record<string, unknown>
    const reasoning = message.reasoning ?? message.reasoning_content
    return {
      text: extractText(message.content),
      model: input.model,
      maxTokens: input.settings.maxTokensFallback,
      usage: {
        ...(typeof usage.prompt_tokens === 'number' ? { promptTokens: usage.prompt_tokens } : {}),
        ...(typeof usage.total_tokens === 'number' ? { totalTokens: usage.total_tokens } : {}),
      },
      ...(typeof choice.finish_reason === 'string' ? { finishReason: choice.finish_reason } : {}),
      ...(typeof reasoning === 'string' && reasoning.trim()
        ? {
            warning:
              'provider returned reasoning despite chat_template_kwargs.enable_thinking=false',
          }
        : {}),
    }
  } finally {
    clearTimeout(timer)
    input.signal?.removeEventListener('abort', onAbort)
  }
}
