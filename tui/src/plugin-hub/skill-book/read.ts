/**
 * Read one file out of an installed skill book, and render the prompt index.
 *
 * The model cannot reach `<skillsDir>` with `fs::*` (that tool is fenced to the
 * workspace root), so this is its only way in. Every path is resolved through
 * realpath and must stay inside the book's own directory; a book that contains
 * a symlink out of itself is unreadable rather than leaking.
 */
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { join, sep } from 'node:path'
import type { ServerStatus } from '../types.js'

/** A book file larger than this is refused rather than truncated. */
export const SKILL_FILE_MAX_BYTES = 256 * 1024

export const SKILL_READ_DEFAULT_CHARS = 32_000
export const SKILL_READ_MAX_CHARS = 64_000

export interface SkillReadRequest {
  skillsDir: string
  id: string
  /** Book-root-relative path; defaults to `SKILL.md`. */
  file?: string
  maxChars?: number
}

export interface SkillReadResult {
  id: string
  file: string
  content: string
  /** Output hit `maxChars`; read the rest with a larger maxChars or another file. */
  truncated: boolean
  bytes: number
}

export function readSkillFile(req: SkillReadRequest): SkillReadResult {
  const id = req.id.trim()
  if (!isPlainId(id)) throw new Error(`非法的 skill id：${req.id}`)
  const file = (req.file ?? 'SKILL.md').trim()
  const segments = splitRelativePath(file)

  const bookDir = realpathSync(join(req.skillsDir, id))
  const target = realpathSync(join(bookDir, ...segments))
  if (target === bookDir || !target.startsWith(`${bookDir}${sep}`)) {
    throw new Error(`拒绝读取 skill 目录之外的路径：${file}`)
  }

  const stat = statSync(target)
  if (!stat.isFile()) throw new Error(`不是文件：${file}`)
  if (stat.size > SKILL_FILE_MAX_BYTES) {
    throw new Error(
      `skill 文件过大：${file}（${Math.ceil(stat.size / 1024)} KiB > ${SKILL_FILE_MAX_BYTES / 1024} KiB）`,
    )
  }

  const text = readFileSync(target, 'utf8')
  const maxChars = clampChars(req.maxChars)
  const truncated = text.length > maxChars
  return {
    id,
    file: segments.join('/'),
    content: truncated ? text.slice(0, maxChars) : text,
    truncated,
    bytes: stat.size,
  }
}

/**
 * The `## Installed skills` prompt section.
 *
 * Only an index: names, ids and one-line descriptions. Bodies stay behind
 * `skill::read`, so a dozen installed books cost a dozen lines of prompt instead
 * of a dozen documents. Disabled books are omitted — they are parked.
 */
export function formatSkillPromptSection(statuses: ServerStatus[]): string {
  const books = statuses.filter((s) => s.skill && s.enabled !== false)
  if (books.length === 0) return ''

  const lines: string[] = [
    '## Installed skills',
    'These are skill books, not tools: read one with skill::read { id } and follow it. Do not call them.',
  ]
  // Reserve room for the "N more installed" tail so the section stays under 4k.
  const budget = 4_000 - lines.join('\n').length - 80
  let used = 0
  let shown = 0
  for (const book of books.slice(0, 25)) {
    const description = book.skill?.description?.trim()
    const source = book.skill?.source ?? 'github'
    const line = `- ${book.name} (id: ${book.id})${description ? ` — ${oneLine(description)}` : ''} [${source}]`
    if (used + line.length + 1 > budget) break
    lines.push(line)
    used += line.length + 1
    shown += 1
  }
  const hidden = books.length - shown
  // No `plugin::list` here: that tool is desktop-only, while this index is
  // injected in every mode. `skill::read` exists wherever the index does.
  if (hidden > 0)
    lines.push(`- …另有 ${hidden} 个已安装 skill 未列出，可用 skill::read 按 id 读取。`)
  return lines.join('\n')
}

function clampChars(value: number | undefined): number {
  const n = Math.trunc(value ?? SKILL_READ_DEFAULT_CHARS)
  if (!Number.isFinite(n) || n <= 0) return SKILL_READ_DEFAULT_CHARS
  return Math.min(n, SKILL_READ_MAX_CHARS)
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').slice(0, 200)
}

function isPlainId(id: string): boolean {
  return Boolean(id) && id !== '.' && id !== '..' && !/[/\\\0]/.test(id)
}

/** `a/b/c.md` → ['a','b','c.md']; refuses absolute, `..`, backslash and NUL. */
function splitRelativePath(file: string): string[] {
  if (!file || file.includes('\0') || file.includes('\\')) {
    throw new Error(`非法的 skill 文件路径：${file}`)
  }
  if (file.startsWith('/') || /^[a-zA-Z]:/.test(file)) {
    throw new Error(`skill 文件路径必须是相对路径：${file}`)
  }
  const segments = file.split('/')
  if (segments.some((s) => s === '' || s === '.' || s === '..')) {
    throw new Error(`非法的 skill 文件路径：${file}`)
  }
  return segments
}
