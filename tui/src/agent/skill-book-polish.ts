/**
 * Asking the default model to smooth a skill book's prose.
 *
 * A skill book is instructions the model will FOLLOW, so a polished book that
 * promises a step the program cannot do is worse than the rough one it replaced.
 * The prompt therefore fixes the facts (id, name, description), sends only the
 * Markdown BODY, and forbids adding capability or dropping a caveat.
 *
 * The frontmatter is never sent and never rewritten: it is the identity the
 * prompt index advertises (`description`), and rewriting it would change what
 * gets injected while the user is looking at a body edit. It is re-attached
 * byte-for-byte from the draft after the model answers.
 */
import type { PolishProvider } from './tool-guidance-polish.js'

export type { PolishProvider }

/** The draft ceiling: the shipped books are ~8 KB, so this only guards a paste. */
export const MAX_SKILL_INPUT_CHARS = 48_000
/** The polished body ceiling; the file itself may be 256 KiB. */
export const MAX_SKILL_BODY_CHARS = 64_000

export interface SkillDocument {
  /** The `---` block INCLUDING its delimiters and trailing newline; '' when absent. */
  frontmatter: string
  /** Everything after the block. */
  body: string
}

/** Split a book without normalising either half — the frontmatter is re-attached as-is. */
export function splitSkillDocument(text: string): SkillDocument {
  const m = /^(---\r?\n[\s\S]*?\r?\n---)[ \t]*\r?\n?/.exec(text)
  if (!m?.[1]) return { frontmatter: '', body: text }
  return { frontmatter: text.slice(0, m[0].length), body: text.slice(m[0].length) }
}

export interface SkillPolishInput {
  id: string
  name: string
  description?: string
  /** The whole draft; only its body is sent. */
  text: string
}

const SYSTEM_PROMPT =
  '你是一名技术文档编辑，正在润色一本 AI agent 的 skill（技能手册）的 Markdown 正文。' +
  '只改表达与结构，不改事实：不得新增原文没有的能力、工具名、命令、路径、参数或步骤，' +
  '不得删除限制、例外与风险提示，保留既有步骤顺序和各级标题的意图。' +
  '保留文中已有的工具调用写法（如 id、命令、代码块）原样。' +
  '只输出润色后的 Markdown 正文：不要 frontmatter（不要开头的 --- 块）、不要外层代码围栏、不要任何说明或前言。'

export function buildSkillPolishPrompt(input: SkillPolishInput): string {
  const lines = [`skill id：${input.id}`, `名称：${input.name}`]
  const description = input.description?.trim()
  if (description) lines.push(`简介（事实，不可改动）：${description}`)
  lines.push('', '需要润色的正文：', splitSkillDocument(input.text).body.trim())
  return lines.join('\n')
}

/**
 * Keep the body the model returned, minus the habits a strict prompt does not
 * always prevent: a re-echoed frontmatter, a fence wrapped around the WHOLE
 * answer, CRLF, trailing blank lines.
 *
 * Fences INSIDE the body are content (a book legitimately shows commands), so
 * only a pair that opens the answer and closes it is treated as a wrapper.
 */
export function cleanPolishedBody(raw: string): { body: string; truncated: boolean } {
  let text = raw.replace(/\r\n/g, '\n').trim()
  text = text.replace(/^---\n[\s\S]*?\n---[ \t]*\n?/, '').trim()

  const fenced = /^```[a-zA-Z0-9_-]*[ \t]*\n([\s\S]*)\n```$/.exec(text)
  if (fenced?.[1]) text = fenced[1].trim()

  text = text.replace(/\n{4,}/g, '\n\n\n').trim()
  if (!text) return { body: '', truncated: false }
  if (text.length <= MAX_SKILL_BODY_CHARS) return { body: text, truncated: false }

  const cut = text.slice(0, MAX_SKILL_BODY_CHARS)
  // A paragraph boundary reads as an ending; a mid-word cut reads as a bug.
  const paragraph = cut.lastIndexOf('\n\n')
  const line = cut.lastIndexOf('\n')
  const stop = paragraph > MAX_SKILL_BODY_CHARS / 2 ? paragraph : line
  return { body: (stop > 0 ? cut.slice(0, stop) : cut).trim(), truncated: true }
}

export interface SkillPolishResult {
  /** The whole document to put back in the editor. */
  text: string
  truncated: boolean
  /** False when the draft had no frontmatter, so the UI can say so. */
  hasFrontmatter: boolean
  /** True when a frontmatter block the model echoed was dropped. */
  strippedFrontmatter: boolean
}

/**
 * One shot, no tools, thinking off. Throws on transport failure so the route can
 * distinguish "the provider refused" (502) from a result to show (200). An empty
 * answer throws too: adopting it would erase the draft.
 */
export async function polishSkillBook(
  provider: PolishProvider,
  input: SkillPolishInput,
  signal: AbortSignal,
): Promise<SkillPolishResult> {
  const doc = splitSkillDocument(input.text)
  const body = doc.body.trim()
  if (!body) throw new Error('skill 正文为空，没有可润色的内容')
  if (body.length > MAX_SKILL_INPUT_CHARS) {
    throw new Error(`skill 正文过长：${body.length} > ${MAX_SKILL_INPUT_CHARS} 字符`)
  }

  const prompt = buildSkillPolishPrompt({ ...input, text: doc.body })
  let raw = ''
  for await (const item of provider.stream([{ role: 'user', content: prompt }], signal, undefined, {
    systemPrompt: SYSTEM_PROMPT,
    reasoningEffort: 'off',
  })) {
    if (item.type === 'text') raw += item.text
  }

  const echoed = /^---\n[\s\S]*?\n---[ \t]*\n?/.test(raw.replace(/\r\n/g, '\n').trim())
  const cleaned = cleanPolishedBody(raw)
  if (!cleaned.body) throw new Error('模型没有返回内容')

  const head =
    doc.frontmatter && !doc.frontmatter.endsWith('\n') ? `${doc.frontmatter}\n` : doc.frontmatter
  return {
    text: `${head}${cleaned.body}\n`,
    truncated: cleaned.truncated,
    hasFrontmatter: Boolean(doc.frontmatter),
    strippedFrontmatter: echoed,
  }
}
