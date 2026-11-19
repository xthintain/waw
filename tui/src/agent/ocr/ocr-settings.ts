/**
 * Vision OCR settings, as the TUI reads them.
 *
 * The web runtime resolves these from an LLM Hub row (category `ocr`) and falls
 * back to the same `OCR_*` variables; a single-user program has no Hub, so the
 * variables ARE the configuration. Keeping the names identical is the point: an
 * `.env` that works for the service works here.
 *
 * A missing key is not an error at boot — it is the normal state of a machine
 * that has never used OCR, and the tool says so when it is called.
 */

export const DEFAULT_OCR_BASE_URL = 'https://llm.g.northlab.cn/v1'
export const DEFAULT_OCR_MODEL = 'qwen35-a3b-64k'
export const DEFAULT_OCR_PROMPT =
  'You are an OCR engine. Extract all visible text from the image. ' +
  'Preserve reading order and line breaks. Return only the recognized text.'
export const DEFAULT_OCR_TIMEOUT_MS = 180_000
/** Per-request output ceiling when the model's own context is unknown. */
export const DEFAULT_OCR_MAX_TOKENS_FALLBACK = 64 * 1024

export interface OcrSettings {
  apiKey: string
  baseUrl: string
  model: string
  timeoutMs: number
  maxTokensFallback: number
  defaultPrompt: string
}

export type OcrSettingsResult = OcrSettings | { error: string }

function positive(raw: string | undefined, fallback: number): number | null {
  const value = Number((raw ?? '').trim() || String(fallback))
  return Number.isFinite(value) && value > 0 ? value : null
}

export function loadOcrSettings(env: NodeJS.ProcessEnv = process.env): OcrSettingsResult {
  const apiKey = (env.OCR_API_KEY ?? '').trim()
  if (!apiKey) {
    return {
      error:
        '未配置 OCR_API_KEY。设置环境变量 OCR_API_KEY（可配 OCR_BASE_URL / OCR_MODEL）后重启，' +
        '或用 shell::exec 调本机已有 OCR 工具把文字写入文件。',
    }
  }
  const timeoutMs = positive(env.OCR_TIMEOUT_MS, DEFAULT_OCR_TIMEOUT_MS)
  if (timeoutMs === null) return { error: 'OCR_TIMEOUT_MS must be a positive number' }
  const maxTokensFallback = positive(env.OCR_MAX_TOKENS_FALLBACK, DEFAULT_OCR_MAX_TOKENS_FALLBACK)
  if (maxTokensFallback === null) {
    return { error: 'OCR_MAX_TOKENS_FALLBACK must be a positive number' }
  }
  return {
    apiKey,
    baseUrl: ((env.OCR_BASE_URL ?? DEFAULT_OCR_BASE_URL).trim() || DEFAULT_OCR_BASE_URL).replace(
      /\/+$/,
      '',
    ),
    model: (env.OCR_MODEL ?? DEFAULT_OCR_MODEL).trim() || DEFAULT_OCR_MODEL,
    timeoutMs,
    maxTokensFallback,
    defaultPrompt: DEFAULT_OCR_PROMPT,
  }
}
