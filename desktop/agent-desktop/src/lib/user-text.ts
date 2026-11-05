/** How much of a user turn the transcript shows before the expand control. */
export const USER_TEXT_PREVIEW_CHARS = 200

/**
 * Character-counted preview (not bytes, not lines): a pasted log or a slash
 * expansion can be thousands of characters and would push the conversation
 * away. Counters use code points so an emoji is never cut in half.
 */
export function previewUserText(
  text: string,
  limit = USER_TEXT_PREVIEW_CHARS,
): { text: string; clipped: boolean; total: number } {
  const chars = Array.from(text)
  if (chars.length <= limit) return { text, clipped: false, total: chars.length }
  return { text: `${chars.slice(0, limit).join('')}…`, clipped: true, total: chars.length }
}
