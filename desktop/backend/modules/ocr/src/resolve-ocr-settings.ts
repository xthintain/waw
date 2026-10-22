// OCR 配置：优先 LLM Hub（category=ocr），否则 OCR_* 环境变量。
import type { LlmHubService } from '@desktop/llm-hub/llm-hub.service'
import {
  DEFAULT_OCR_BASE_URL,
  DEFAULT_OCR_CONVERSATION_TTL_SECONDS,
  DEFAULT_OCR_MAX_TOKENS_FALLBACK,
  DEFAULT_OCR_MODEL,
  DEFAULT_OCR_PROMPT,
  DEFAULT_OCR_SQLITE_PATH,
  DEFAULT_OCR_TIMEOUT_MS,
  loadOcrSettings,
  type OcrSettings,
} from './ocr-settings'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('resolve-ocr-settings', 'sys', 'basic')

export type OcrSettingsLoader = () =>
  OcrSettings | { error: string } | Promise<OcrSettings | { error: string }>

function loadOcrMeta(env: NodeJS.ProcessEnv = process.env):
  | {
      timeoutMs: number
      sqlitePath: string
      conversationTtlSeconds: number
      maxTokensFallback: number
      defaultPrompt: string
    }
  | { error: string } {
  const sqlitePath =
    (env.OCR_SQLITE_PATH ?? DEFAULT_OCR_SQLITE_PATH).trim() || DEFAULT_OCR_SQLITE_PATH
  const timeoutMs = Number((env.OCR_TIMEOUT_MS ?? String(DEFAULT_OCR_TIMEOUT_MS)).trim())
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return { error: 'OCR_TIMEOUT_MS must be a positive number' }
  }
  const conversationTtlSeconds = Number(
    (env.OCR_CONVERSATION_TTL_SECONDS ?? String(DEFAULT_OCR_CONVERSATION_TTL_SECONDS)).trim(),
  )
  if (!Number.isFinite(conversationTtlSeconds) || conversationTtlSeconds <= 0) {
    return { error: 'OCR_CONVERSATION_TTL_SECONDS must be a positive number' }
  }
  const maxTokensFallback = Number(
    (env.OCR_MAX_TOKENS_FALLBACK ?? String(DEFAULT_OCR_MAX_TOKENS_FALLBACK)).trim(),
  )
  if (!Number.isFinite(maxTokensFallback) || maxTokensFallback <= 0) {
    return { error: 'OCR_MAX_TOKENS_FALLBACK must be a positive number' }
  }
  return {
    timeoutMs,
    sqlitePath,
    conversationTtlSeconds,
    maxTokensFallback,
    defaultPrompt: DEFAULT_OCR_PROMPT,
  }
}

/** 优先 LLM Hub OCR 绑定；失败则回退 OCR_*。 */
export async function resolveOcrSettings(
  hub?: LlmHubService,
  env: NodeJS.ProcessEnv = process.env,
): Promise<OcrSettings | { error: string }> {
  log.debug({ hasHub: Boolean(hub) }, 'resolve ocr settings start')
  const meta = loadOcrMeta(env)
  if ('error' in meta) {
    log.warn({ err: meta.error }, 'resolve ocr settings failed')
    return meta
  }

  if (hub) {
    try {
      const bound = await hub.ensureOcrBoundFromEnv(env)
      if (bound) {
        const profile = await hub.getProfileForHubModelAsync(bound.hubModelId)
        if (profile?.apiKey?.trim()) {
          const settings: OcrSettings = {
            apiKey: profile.apiKey.trim(),
            baseUrl: profile.baseUrl.replace(/\/+$/, '') || DEFAULT_OCR_BASE_URL,
            model: profile.model.trim() || DEFAULT_OCR_MODEL,
            timeoutMs: meta.timeoutMs,
            sqlitePath: meta.sqlitePath,
            conversationTtlSeconds: meta.conversationTtlSeconds,
            maxTokensFallback: bound.contextTokens || meta.maxTokensFallback,
            defaultPrompt: meta.defaultPrompt,
          }
          log.debug({ model: settings.model }, 'resolve ocr settings from hub')
          return settings
        }
      }
    } catch {
      /* fall through to env */
    }
  }

  const settings = loadOcrSettings(env)
  if ('error' in settings) {
    log.warn({ err: settings.error }, 'resolve ocr settings from env failed')
  } else {
    log.debug({ model: settings.model }, 'resolve ocr settings from env')
  }
  return settings
}

export function ocrSettingsLoaderForHub(hub: LlmHubService): OcrSettingsLoader {
  return () => resolveOcrSettings(hub)
}
