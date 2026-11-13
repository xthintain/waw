import type { LlmMessage, LlmUserContentPart } from './types'

type ImagePart = Extract<LlmUserContentPart, { type: 'image_url' }>
type TextPart = Extract<LlmUserContentPart, { type: 'text' }>

function isImagePart(p: LlmUserContentPart): p is ImagePart {
  return p.type === 'image_url'
}

function isTextPart(p: LlmUserContentPart): p is TextPart {
  return p.type === 'text'
}

function isCompletedAssistant(m: LlmMessage): boolean {
  return m.role === 'assistant' && !(m.tool_calls && m.tool_calls.length > 0)
}

function userHasImage(m: LlmMessage): boolean {
  return m.role === 'user' && Array.isArray(m.content) && m.content.some(isImagePart)
}

function withoutImages(m: Extract<LlmMessage, { role: 'user' }>): LlmMessage | null {
  if (typeof m.content === 'string') return m
  const texts = m.content.filter(isTextPart)
  if (texts.length === 0) return null
  if (texts.length === 1) return { role: 'user', content: texts[0]!.text }
  return { role: 'user', content: texts }
}

/**
 * 已完成助手回复之后：最多保留当前回合最后一张 image_url。
 * 更早的图全部丢掉（含同一轮多次 read_image）。回复结束后一张都不留。
 */
export function stripHistoricalImages(messages: LlmMessage[]): LlmMessage[] {
  let lastCompletedAssistant = -1
  for (let i = 0; i < messages.length; i++) {
    if (isCompletedAssistant(messages[i]!)) lastCompletedAssistant = i
  }
  let keepImageAt = -1
  for (let i = lastCompletedAssistant + 1; i < messages.length; i++) {
    if (userHasImage(messages[i]!)) keepImageAt = i
  }
  const out: LlmMessage[] = []
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]!
    if (m.role !== 'user' || typeof m.content === 'string') {
      out.push(m)
      continue
    }
    if (i !== keepImageAt) {
      const stripped = withoutImages(m)
      if (stripped) out.push(stripped)
      continue
    }
    const texts = m.content.filter(isTextPart)
    const images = m.content.filter(isImagePart)
    const last = images.at(-1)
    const parts: LlmUserContentPart[] = last ? [...texts, last] : texts
    if (parts.length === 0) continue
    out.push({ role: 'user', content: parts })
  }
  return out
}
