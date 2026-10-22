import type { LlmUserContent, LlmUserContentPart } from './types'

/** 抽出 user 消息里的纯文本（忽略 image_url），供 tool_choice / 归档 / 估算。 */
export function llmUserText(content: LlmUserContent): string {
  if (typeof content === 'string') return content
  return content
    .filter((p): p is Extract<LlmUserContentPart, { type: 'text' }> => p.type === 'text')
    .map((p) => p.text)
    .join('\n')
}

export function llmUserHasImage(content: LlmUserContent): boolean {
  if (typeof content === 'string') return false
  return content.some((p) => p.type === 'image_url')
}
