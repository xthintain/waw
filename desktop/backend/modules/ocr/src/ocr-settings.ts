// OCR 环境配置：OpenAI-compatible vision 网关 + 本地 SQLite 临时对话。
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('ocr-settings', 'sys', 'basic')

export const DEFAULT_OCR_BASE_URL = 'https://llm.g.northlab.cn/v1'
export const DEFAULT_OCR_MODEL = 'qwen35-a3b-64k'
export const DEFAULT_OCR_PROMPT =
  'You are an OCR engine. Extract all visible text from the image. ' +
  'Preserve reading order and line breaks. Return only the recognized text.'
export const DEFAULT_OCR_SQLITE_PATH = 'data/ocr/conversations.sqlite'
export const DEFAULT_OCR_CONVERSATION_TTL_SECONDS = 30 * 60
export const DEFAULT_OCR_TIMEOUT_MS = 180_000
export const DEFAULT_OCR_MAX_TOKENS_FALLBACK = 64 * 1024

export type OcrSettings = {
  apiKey: string
  baseUrl: string
  model: string
  timeoutMs: number
  sqlitePath: string
  conversationTtlSeconds: number
  maxTokensFallback: number
  defaultPrompt: string
}

export function loadOcrSettings(
  env: NodeJS.ProcessEnv = process.env,
): OcrSettings | { error: string } {
  const apiKey = (env.OCR_API_KEY ?? '').trim()
  if (!apiKey) return { error: 'OCR_API_KEY is required' }

  log.debug(
    { model: env.OCR_MODEL ?? DEFAULT_OCR_MODEL, event: 'ocr.settings.loaded' },
    'ocr settings loaded',
  )

  const baseUrl = (env.OCR_BASE_URL ?? DEFAULT_OCR_BASE_URL).trim().replace(/\/+$/, '')
  const model = (env.OCR_MODEL ?? DEFAULT_OCR_MODEL).trim() || DEFAULT_OCR_MODEL
  const sqlitePath =
    (env.OCR_SQLITE_PATH ?? DEFAULT_OCR_SQLITE_PATH).trim() || DEFAULT_OCR_SQLITE_PATH

  const timeoutRaw = (env.OCR_TIMEOUT_MS ?? String(DEFAULT_OCR_TIMEOUT_MS)).trim()
  const timeoutMs = Number(timeoutRaw)
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return { error: 'OCR_TIMEOUT_MS must be a positive number' }
  }

  const ttlRaw = (
    env.OCR_CONVERSATION_TTL_SECONDS ?? String(DEFAULT_OCR_CONVERSATION_TTL_SECONDS)
  ).trim()
  const conversationTtlSeconds = Number(ttlRaw)
  if (!Number.isFinite(conversationTtlSeconds) || conversationTtlSeconds <= 0) {
    return { error: 'OCR_CONVERSATION_TTL_SECONDS must be a positive number' }
  }

  const fallbackRaw = (
    env.OCR_MAX_TOKENS_FALLBACK ?? String(DEFAULT_OCR_MAX_TOKENS_FALLBACK)
  ).trim()
  const maxTokensFallback = Number(fallbackRaw)
  if (!Number.isFinite(maxTokensFallback) || maxTokensFallback <= 0) {
    return { error: 'OCR_MAX_TOKENS_FALLBACK must be a positive number' }
  }

  return {
    apiKey,
    baseUrl,
    model,
    timeoutMs,
    sqlitePath,
    conversationTtlSeconds,
    maxTokensFallback,
    defaultPrompt: DEFAULT_OCR_PROMPT,
  }
}
