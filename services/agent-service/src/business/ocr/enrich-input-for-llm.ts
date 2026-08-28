// 组装送给模型的 user content：正文与图片 OCR 块分离；UI 仍用原始 input。
// 同时把附件本地路径暴露给模型，使其能自行 read_file / shell 读取。
import type { AttachmentRef } from '@waw/shared-types'
import { materializeAttachmentImage } from './materialize-attachment-image'
import { findLocalUploadByAttachmentId } from './materialize-attachment-image'
import { runReadImageOcr } from './run-read-image-ocr'
import { layerLogger } from '../../shared/logger'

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
  /** 测试注入 */
  ocrFile?: (path: string) => Promise<{ ok: true; text: string } | { ok: false; error: string }>
  materialize?: typeof materializeAttachmentImage
  runOcr?: typeof runReadImageOcr
}

/**
 * 用户正文保持独立；图片 OCR 以 `<waw:image_ocr>` 块追加（不与正文掺杂）。
 * 非图片附件仅列元数据；图片与非图片均尽量带上本地路径，供模型自行读取。
 */
export async function enrichInputForLlm(opts: EnrichInputForLlmOpts): Promise<string> {
  const startedAt = Date.now()
  const attachments = opts.attachments ?? []
  log.info(
    { sessionId: opts.sessionId, attachmentCount: attachments.length },
    'enrich input for llm start',
  )
  const parts: string[] = []
  const trimmed = opts.input.trimEnd()
  if (trimmed) parts.push(trimmed)

  if (attachments.length === 0) {
    return parts.join('\n\n') || opts.input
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
    { sessionId: opts.sessionId, imageCount: images.length, ms: Date.now() - startedAt },
    'enrich input for llm done',
  )
  return parts.join('\n\n')
}
