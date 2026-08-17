export { resolveOcrMaxTokens } from './ocr-max-tokens'
export {
  DEFAULT_OCR_BASE_URL,
  DEFAULT_OCR_MODEL,
  DEFAULT_OCR_PROMPT,
  DEFAULT_OCR_SQLITE_PATH,
  DEFAULT_OCR_CONVERSATION_TTL_SECONDS,
  DEFAULT_OCR_TIMEOUT_MS,
  DEFAULT_OCR_MAX_TOKENS_FALLBACK,
  loadOcrSettings,
} from './ocr-settings'
export type { OcrSettings } from './ocr-settings'
export {
  buildOcrChatCompletionBody,
  callOcrChatCompletion,
  encodeImageAsDataUrl,
  mimeForImagePath,
  parseOcrCompletionPayload,
  summarizeOcrRequest,
} from './ocr-client'
export type { OcrChatCompletionBody, OcrCompletionResult } from './ocr-client'
export { OcrConversationStore, getOcrConversationStore } from './ocr-conversation-store'
export type { OcrConversationRecord, InsertOcrConversationInput } from './ocr-conversation-store'
export { runReadImageOcr } from './run-read-image-ocr'
export type {
  RunReadImageOcrInput,
  RunReadImageOcrOk,
  RunReadImageOcrErr,
} from './run-read-image-ocr'
export { enrichInputForLlm, formatImageOcrBlock } from './enrich-input-for-llm'
export {
  findLocalUploadByAttachmentId,
  materializeAttachmentImage,
  defaultUploadLocalRoots,
} from './materialize-attachment-image'
export { resolveOcrSettings, ocrSettingsLoaderForHub } from './resolve-ocr-settings'
export type { OcrSettingsLoader } from './resolve-ocr-settings'
