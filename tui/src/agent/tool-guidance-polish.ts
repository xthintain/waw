/**
 * Asking the default model to smooth a user-written tool note.
 *
 * The user writes the note; this rewrites its EXPRESSION only. Facts are the
 * contract: the tool's name and description are handed to the model as fixed,
 * and the prompt forbids inventing capabilities or parameters — a polished note
 * that promises something the tool cannot do is worse than the rough one it
 * replaced, because the model will act on it.
 *
 * Output is one plain paragraph: it is pasted into a schema description, where
 * headings and fences would read as markup the model may imitate in its answer.
 */
import type { LlmMessage, LlmReasoningEffort, LlmStreamItem } from '@waw/llm-compat'

/** Same ceiling the save route enforces, so a polished note cannot fail to save. */
export const MAX_GUIDANCE_CHARS = 4_000

/**
 * What this module needs from a provider; the real one (`LlmProvider`) is
 * assignable to it, so tests can pass a two-line fake instead of a wire.
 */
export interface PolishProvider {
  stream(
    messages: LlmMessage[],
    signal: AbortSignal,
    tools?: undefined,
    opts?: { systemPrompt?: string; reasoningEffort?: LlmReasoningEffort },
  ): AsyncIterable<LlmStreamItem>
}

export interface PolishInput {
  name: string
  /** The definition's own description — the facts the note must not contradict. */
  description?: string
  /** The draft the user is polishing. */
  text: string
}

const SYSTEM_PROMPT =
  '你是一名技术写作编辑，正在润色 AI agent 工具的「用法」说明。只改表达，不改事实：' +
  '不得新增工具没有的能力、参数或返回字段，不得删除原文里的限制与例外。' +
  '输出一段中文纯文本（不超过 200 字），说明何时该用这个工具、何时不该用或该改用别的工具；' +
  '不要 Markdown、不要标题、不要引号包裹、不要以「用法：」开头。只输出正文。'

export function buildPolishPrompt(input: PolishInput): string {
  const lines = [`工具名：${input.name}`]
  const description = input.description?.trim()
  if (description) lines.push(`工具说明（事实，不可改动）：${description}`)
  lines.push('', '需要润色的草稿：', input.text.trim())
  return lines.join('\n')
}

/**
 * Strip what the model added beyond the paragraph, and bound the result.
 *
 * Fences and a leading label are the two habits that survive even a strict
 * prompt; removing them here is cheaper than re-asking, and keeps the saved
 * text from landing in the schema as "```用法：…```".
 */
export function cleanPolishedText(raw: string): { text: string; truncated: boolean } {
  let text = raw.trim()
  text = text.replace(/^```[^\n]*\n?/, '').replace(/\n?```$/, '')
  text = text.replace(/^用法[:：]\s*/, '')
  text = text
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  if (text.length <= MAX_GUIDANCE_CHARS) return { text, truncated: false }

  const cut = text.slice(0, MAX_GUIDANCE_CHARS)
  // End on a sentence where one exists; a mid-clause cut reads like a bug.
  const lastStop = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('；'), cut.lastIndexOf('\n'))
  return { text: (lastStop > 0 ? cut.slice(0, lastStop + 1) : cut).trim(), truncated: true }
}

/**
 * One shot, no tools, thinking off. Throws on transport failure so the route can
 * tell "the provider refused" (502) from "we made something up" (200).
 * An empty answer throws too: an empty draft would silently erase the user's
 * text when the panel adopts the result.
 */
export async function polishGuidance(
  provider: PolishProvider,
  input: PolishInput,
  signal: AbortSignal,
): Promise<{ text: string; truncated: boolean }> {
  const prompt = buildPolishPrompt(input)
  let raw = ''
  for await (const item of provider.stream([{ role: 'user', content: prompt }], signal, undefined, {
    systemPrompt: SYSTEM_PROMPT,
    reasoningEffort: 'off',
  })) {
    if (item.type === 'text') raw += item.text
  }
  const result = cleanPolishedText(raw)
  if (!result.text) throw new Error('模型没有返回内容')
  return result
}
