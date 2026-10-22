// 对本地图片文件跑 OCR（供 read_image 工具与用户发图自动注入共用）。
import {
  buildOcrChatCompletionBody,
  callOcrChatCompletion,
  encodeImageAsDataUrl,
  summarizeOcrRequest,
  type OcrCompletionResult,
} from './ocr-client'
import { getOcrConversationStore, type OcrConversationStore } from './ocr-conversation-store'
import { loadOcrSettings, type OcrSettings } from './ocr-settings'
import type { OcrSettingsLoader } from './resolve-ocr-settings'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('run-read-image-ocr', 'llm', 'basic')

export type RunReadImageOcrInput = {
  imagePath: string
  sessionId?: string
  prompt?: string
  model?: string
  detail?: string
  signal?: AbortSignal
  loadSettings?: OcrSettingsLoader
  getStore?: (sqlitePath: string) => OcrConversationStore
  callOcr?: (opts: {
    settings: OcrSettings
    body: ReturnType<typeof buildOcrChatCompletionBody>
    signal?: AbortSignal
  }) => Promise<OcrCompletionResult>
  encodeImage?: (path: string) => string
}

export type RunReadImageOcrOk = {
  ok: true
  text: string
  conversationId: string
  expiresAt: number
  model: string
  maxTokens: number
  usage: OcrCompletionResult['usage']
  finishReason?: string
  path: string
  warning?: string
}

export type RunReadImageOcrErr = {
  ok: false
  error: string
  path: string
}

export async function runReadImageOcr(
  input: RunReadImageOcrInput,
): Promise<RunReadImageOcrOk | RunReadImageOcrErr> {
  const startedAt = Date.now()
  log.info({ path: input.imagePath, sessionId: input.sessionId }, 'read image ocr start')
  const loaded = await Promise.resolve((input.loadSettings ?? loadOcrSettings)())
  if ('error' in loaded) {
    log.warn({ path: input.imagePath, err: loaded.error }, 'read image ocr settings failed')
    return { ok: false, error: loaded.error, path: input.imagePath }
  }

  try {
    const encode = input.encodeImage ?? encodeImageAsDataUrl
    const dataUrl = encode(input.imagePath)
    const prompt = input.prompt?.trim() || loaded.defaultPrompt
    const model = input.model?.trim() || loaded.model
    const detail = input.detail?.trim() || 'auto'
    const body = buildOcrChatCompletionBody({
      model,
      dataUrl,
      prompt,
      maxTokensFallback: loaded.maxTokensFallback,
      detail,
    })
    const call = input.callOcr ?? callOcrChatCompletion
    const result = await call({ settings: loaded, body, signal: input.signal })
    const store = (input.getStore ?? getOcrConversationStore)(loaded.sqlitePath)
    const saved = store.insert({
      sessionId: input.sessionId,
      model: result.model,
      imagePath: input.imagePath,
      prompt,
      requestSummary: summarizeOcrRequest(body),
      responseText: result.text,
      reasoning: result.reasoning,
      promptTokens: result.usage.promptTokens,
      completionTokens: result.usage.completionTokens,
      ttlSeconds: loaded.conversationTtlSeconds,
    })
    log.info(
      { path: input.imagePath, model: result.model, ms: Date.now() - startedAt },
      'read image ocr done',
    )
    return {
      ok: true,
      text: result.text,
      conversationId: saved.id,
      expiresAt: saved.expiresAt,
      model: result.model,
      maxTokens: result.maxTokens,
      usage: result.usage,
      finishReason: result.finishReason,
      path: input.imagePath,
      warning:
        result.reasoning != null
          ? 'provider returned reasoning despite chat_template_kwargs.enable_thinking=false'
          : undefined,
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    log.error({ path: input.imagePath, err: msg }, 'read image ocr failed')
    return {
      ok: false,
      error: msg,
      path: input.imagePath,
    }
  }
}
