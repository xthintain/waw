// plugins/attachment/user-content.ts — turn attachments into what the model receives.
//
// Mirrors the web agent's `enrich-input-for-llm` with OCR disabled (the TUI has
// no OCR service): images are inlined as `image_url` data URLs so a vision model
// can look at them, and every other attachment becomes a line naming its local
// path, which the model can open with `fs::read_file` / `shell::exec`.
//
// The user's own text stays separate: the UI renders what they typed, while the
// model gets the text plus the attachment block.
import { readFile } from 'node:fs/promises'
import type { LlmUserContent, LlmUserContentPart } from '@waw/llm-compat'
import type { TurnAttachment } from '../../agent/types.js'

const IMAGE_MIME = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp'])

/**
 * The block the web agent appends for non-image files.
 *
 * Kept verbatim in spirit (same words, same fields) because the model's prompt
 * was tuned against it: a path plus the hint that it is readable from disk.
 */
export function formatNonImageAttachmentLines(attachments: TurnAttachment[]): string {
  const lines = attachments.map(
    (a) => `- ${a.filename} (${a.contentType}, ${a.size} bytes) local_path=${a.path} id=${a.id}`,
  )
  return (
    `[用户附件]\n${lines.join('\n')}\n\n` +
    '提示：可对附件本地路径使用 fs::read_file / shell::exec 直接读取。'
  )
}

/** A data URL for a stored image, or null when the blob cannot be read. */
async function imageDataUrl(attachment: TurnAttachment): Promise<string | null> {
  try {
    const bytes = await readFile(attachment.path)
    return `data:${attachment.contentType};base64,${bytes.toString('base64')}`
  } catch {
    return null
  }
}

/**
 * Build the user turn's content.
 *
 * Images that cannot be read fall back to the path line rather than failing the
 * run: the file is still on disk, so the model can reach it the other way.
 */
export async function buildUserContent(
  text: string,
  attachments: readonly TurnAttachment[] = [],
): Promise<LlmUserContent> {
  if (attachments.length === 0) return text

  const parts: LlmUserContentPart[] = []
  const asPaths: TurnAttachment[] = []
  for (const attachment of attachments) {
    if (!IMAGE_MIME.has(attachment.contentType)) {
      asPaths.push(attachment)
      continue
    }
    const url = await imageDataUrl(attachment)
    if (url) parts.push({ type: 'image_url', image_url: { url } })
    else asPaths.push(attachment)
  }

  let body = text
  if (asPaths.length > 0) {
    const block = formatNonImageAttachmentLines(asPaths)
    body = body.trim() ? `${body}\n\n${block}` : block
  }
  if (parts.length === 0) return body
  return body.trim() ? [{ type: 'text', text: body }, ...parts] : parts
}
