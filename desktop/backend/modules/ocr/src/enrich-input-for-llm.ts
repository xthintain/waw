// 组装送给模型的 user content：正文与图片 OCR 块分离；UI 仍用原始 input。
// read_image 启用时自动 OCR；禁用时把图片编成 OpenAI/vLLM image_url 直送聊天模型。
import type { AttachmentRef } from '@desktop/shared-types'
import type { LlmMessage, LlmUserContentPart } from '@desktop/llm-hub/llm-provider'
import { materializeAttachmentImage } from './materialize-attachment-image'
import { findLocalUploadByAttachmentId } from './materialize-attachment-image'
import { encodeImageAsDataUrl } from './ocr-client'
import { runReadImageOcr } from './run-read-image-ocr'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('enrich-input-for-llm', 'run', 'basic')

export function formatImageOcrBlock(opts: {
  filename: string
  attachmentId: string
  body: string
  localPath?: string
}): string {
  const text = opts.body.trimEnd()
  const pathAttr = opts.localPath ? ` path=${JSON.stringify(opts.localPath)}` : ''
  return (
    `<waw:image_ocr filename=${JSON.stringify(opts.filename)} attachment_id=${JSON.stringify(opts.attachmentId)}${pathAttr}>\n` +
    `${text}\n` +
    `</waw:image_ocr>`
  )
}

export function formatNonImageAttachmentLines(attachments: AttachmentRef[]): string {
  const lines = attachments.map((a) => {
    const base = `- ${a.filename} (${a.contentType}, ${a.size} bytes)${a.url ? ` url=${a.url}` : ''} id=${a.id}`
    const local = findLocalUploadByAttachmentId(a.id)
    return local ? `${base} local_path=${local}` : base
  })
  return `[用户附件]\n${lines.join('\n')}\n\n提示：可对附件本地路径使用 fs::read_file / shell::exec 直接读取。`
}

export type EnrichInputForLlmOpts = {
  input: string
  attachments?: AttachmentRef[]
  sessionId?: string
  accessToken?: string
  signal?: AbortSignal
  /** false：跳过 OCR，图片走 image_url 直送模型。默认 true。 */
  ocrEnabled?: boolean
  /** 测试注入 */
  ocrFile?: (path: string) => Promise<{ ok: true; text: string } | { ok: false; error: string }>
  materialize?: typeof materializeAttachmentImage
  runOcr?: typeof runReadImageOcr
}

export type EnrichedLlmInput = {
  text: string
  imageParts?: Extract<LlmUserContentPart, { type: 'image_url' }>[]
}

export function toUserLlmMessage(enriched: EnrichedLlmInput): LlmMessage {
  if (!enriched.imageParts?.length) {
    return { role: 'user', content: enriched.text }
  }
  const parts: LlmUserContentPart[] = []
  if (enriched.text.trim()) parts.push({ type: 'text', text: enriched.text })
  parts.push(...enriched.imageParts)
  return { role: 'user', content: parts.length ? parts : [{ type: 'text', text: '' }] }
}

/**
 * 用户正文保持独立。
 * OCR 开启：图片以 `<waw:image_ocr>` 块追加。
 * OCR 关闭：图片编成 vLLM/OpenAI `image_url` 块，不跑 vision OCR。
 */
export async function enrichInputForLlm(opts: EnrichInputForLlmOpts): Promise<EnrichedLlmInput> {
  const startedAt = Date.now()
  const attachments = opts.attachments ?? []
  const ocrEnabled = opts.ocrEnabled !== false
  log.info(
    { sessionId: opts.sessionId, attachmentCount: attachments.length, ocrEnabled },
    'enrich input for llm start',
  )
  const parts: string[] = []
  const imageParts: Extract<LlmUserContentPart, { type: 'image_url' }>[] = []
  const trimmed = opts.input.trimEnd()
  if (trimmed) parts.push(trimmed)

  if (attachments.length === 0) {
    return { text: parts.join('\n\n') || opts.input }
  }

  const images = attachments.filter((a) => a.contentType.startsWith('image/'))
  const others = attachments.filter((a) => !a.contentType.startsWith('image/'))
  if (others.length > 0) {
    parts.push(formatNonImageAttachmentLines(others))
  }

  const materialize = opts.materialize ?? materializeAttachmentImage
  for (const img of images) {
    const got = await materialize({
      attachment: img,
      accessToken: opts.accessToken,
      signal: opts.signal,
    })
    if ('error' in got) {
      parts.push(
        formatImageOcrBlock({
          filename: img.filename,
          attachmentId: img.id,
          body: `[read_image failed] ${got.error}`,
          localPath: findLocalUploadByAttachmentId(img.id) ?? undefined,
        }),
      )
      continue
    }
    try {
      if (!ocrEnabled) {
        try {
          const url = encodeImageAsDataUrl(got.path)
          imageParts.push({ type: 'image_url', image_url: { url, detail: 'auto' } })
          parts.push(
            `[用户图片直送模型 filename=${JSON.stringify(img.filename)} attachment_id=${JSON.stringify(img.id)} path=${JSON.stringify(got.path)}]`,
          )
        } catch (err) {
          parts.push(
            formatImageOcrBlock({
              filename: img.filename,
              attachmentId: img.id,
              body: `[image encode failed] ${err instanceof Error ? err.message : String(err)}`,
              localPath: got.path,
            }),
          )
        }
        continue
      }
      const ocr = opts.ocrFile
        ? await opts.ocrFile(got.path)
        : await (opts.runOcr ?? runReadImageOcr)({
            imagePath: got.path,
            sessionId: opts.sessionId,
            signal: opts.signal,
          })
      if (ocr.ok) {
        parts.push(
          formatImageOcrBlock({
            filename: img.filename,
            attachmentId: img.id,
            body: ocr.text || '(empty OCR)',
            localPath: got.path,
          }),
        )
      } else {
        parts.push(
          formatImageOcrBlock({
            filename: img.filename,
            attachmentId: img.id,
            body: `[read_image failed] ${ocr.error}`,
            localPath: got.path,
          }),
        )
      }
    } finally {
      got.cleanup()
    }
  }

  log.debug(
    {
      sessionId: opts.sessionId,
      imageCount: images.length,
      ocrEnabled,
      visionParts: imageParts.length,
      ms: Date.now() - startedAt,
    },
    'enrich input for llm done',
  )
  return {
    text: parts.join('\n\n'),
    ...(imageParts.length ? { imageParts } : {}),
  }
}
