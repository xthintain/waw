/**
 * Read one file out of an installed skill book, and render the prompt index.
 *
 * The model cannot reach `<skillsDir>` with `fs::*` (that tool is fenced to the
 * workspace root), so this is its only way in. Every path is resolved through
 * realpath and must stay inside the book's own directory; a book that contains
 * a symlink out of itself is unreadable rather than leaking.
 */
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, relative } from 'node:path'
import type { ServerStatus } from '../types.js'

/** A book file larger than this is refused rather than truncated. */
export const SKILL_FILE_MAX_BYTES = 256 * 1024

/** Book-local directory holding a user's edited copy of `SKILL.md`. */
export const SKILL_EDIT_DIR = '.edited'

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
  /** `content` is the user's override (`.edited/SKILL.md`), not the shipped file. */
  edited: boolean
}

export interface SkillTextRequest {
  skillsDir: string
  id: string
  /** Read the shipped `SKILL.md` even when an edit exists. */
  base?: boolean
}

export interface SkillTextResult {
  text: string
  /** The text came from `<book>/.edited/SKILL.md`. */
  edited: boolean
  bytes: number
  mtimeMs: number
}

/**
 * The whole `SKILL.md`, untruncated — the counterpart of `readSkillFile` for an
 * editor, which must not be handed a 64k slice of a 200 KiB book. Same id and
 * realpath fences; the same size ceiling still applies.
 *
 * An edit wins over the shipped file, which is why `skill::read` and the spec
 * tools pick up a save without any of them knowing the override exists.
 */
export function readSkillText(req: SkillTextRequest): SkillTextResult {
  const id = req.id.trim()
  if (!isPlainId(id)) throw new Error(`非法的 skill id：${req.id}`)
  const bookDir = resolveContainedBookDir(req.skillsDir, id)
  if (!req.base) {
    const edited = tryReadBookFile(bookDir, [SKILL_EDIT_DIR, 'SKILL.md'])
    if (edited) return { ...edited, edited: true }
  }
  return { ...readBookFile(bookDir, ['SKILL.md']), edited: false }
}

export function readSkillFile(req: SkillReadRequest): SkillReadResult {
  const id = req.id.trim()
  if (!isPlainId(id)) throw new Error(`非法的 skill id：${req.id}`)
  const file = (req.file ?? 'SKILL.md').trim()
  const segments = splitRelativePath(file)

  const bookDir = resolveContainedBookDir(req.skillsDir, id)
  // Asking for `SKILL.md` means "the book", so it resolves through the override.
  const requestedMain = segments.length === 1 && segments[0] === 'SKILL.md'
  const override = requestedMain ? tryReadBookFile(bookDir, [SKILL_EDIT_DIR, 'SKILL.md']) : null
  const source = override ?? readBookFile(bookDir, segments)

  const maxChars = clampChars(req.maxChars)
  const truncated = source.text.length > maxChars
  return {
    id,
    file: segments.join('/'),
    content: truncated ? source.text.slice(0, maxChars) : source.text,
    truncated,
    bytes: source.bytes,
    edited: override !== null,
  }
}

function isSameDir(a: string, b: string): boolean {
  const left = process.platform === 'win32' ? a.toLowerCase() : a
  const right = process.platform === 'win32' ? b.toLowerCase() : b
  return relative(left, right) === ''
}

function isInsideDir(parent: string, child: string): boolean {
  const p = process.platform === 'win32' ? parent.toLowerCase() : parent
  const c = process.platform === 'win32' ? child.toLowerCase() : child
  const rel = relative(p, c)
  if (rel === '') return true
  if (isAbsolute(rel)) return false
  return !rel.split(/[\\/]/).some((part) => part === '..')
}

function resolveContainedBookDir(skillsDir: string, id: string): string {
  const skillsRoot = realpathSync(skillsDir)
  const bookDir = realpathSync(join(skillsRoot, id))
  if (isSameDir(skillsRoot, bookDir) || !isInsideDir(skillsRoot, bookDir)) {
    throw new Error(`拒绝读取 skill 目录之外的路径：${id}`)
  }
  return bookDir
}

/** The override, when it exists; an absent override is not an error. */
function tryReadBookFile(bookDir: string, segments: string[]): SkillTextResult | null {
  return existsSync(join(bookDir, ...segments)) ? readBookFile(bookDir, segments) : null
}

/** One fenced, size-checked read. */
function readBookFile(bookDir: string, segments: string[]): SkillTextResult {
  const file = segments.join('/')
  const target = realpathSync(join(bookDir, ...segments))
  if (isSameDir(bookDir, target) || !isInsideDir(bookDir, target)) {
    throw new Error(`拒绝读取 skill 目录之外的路径：${file}`)
  }

  const stat = statSync(target)
  if (!stat.isFile()) throw new Error(`不是文件：${file}`)
  if (stat.size > SKILL_FILE_MAX_BYTES) {
    throw new Error(
      `skill 文件过大：${file}（${Math.ceil(stat.size / 1024)} KiB > ${SKILL_FILE_MAX_BYTES / 1024} KiB）`,
    )
  }

  return {
    text: readFileSync(target, 'utf8'),
    edited: false,
    bytes: stat.size,
    mtimeMs: stat.mtimeMs,
  }
}

/** Most books the prompt index will list. The shipped 33 fit comfortably. */
export const SKILL_INDEX_MAX_BOOKS = 60

/** Character budget for the whole `## Installed skills` section. */
export const SKILL_INDEX_MAX_CHARS = 12_000

/**
 * Core guide books that must never be squeezed out of the index, in order.
 * They are the entry points the system prompt names by hand.
 */
export const SKILL_INDEX_CORE_IDS = ['waw-tools', 'waw-workflow', 'waw-plugins'] as const

const CORE_RANK = new Map<string, number>(SKILL_INDEX_CORE_IDS.map((id, i) => [id, i]))

/**
 * The `## Installed skills` prompt section.
 *
 * Only an index: names, ids and one-line descriptions. Bodies stay behind
 * `skill::read`, so a dozen installed books cost a dozen lines of prompt instead
 * of a dozen documents. Disabled books are omitted — they are parked.
 *
 * ORDER: core guide books first, then user-installed books, then the rest of
 * the built-ins in manifest order. A full built-in set (33 books) plus a
 * handful of user books fits inside the budget; if a user installs more than
 * the cap, the guides and their own books are the ones that stay visible.
 */
export function formatSkillPromptSection(statuses: ServerStatus[]): string {
  const books = statuses.filter((s) => s.skill && s.enabled !== false)
  if (books.length === 0) return ''

  const lines: string[] = [
    '## Installed skills',
    'These are skill books, not tools: read one with skill::read { id } and follow it. Do not call them.',
  ]
  const ordered = books
    .map((book, index) => ({
      book,
      index,
      rank: indexRank(book),
    }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.book)

  // Reserve room for the "N more installed" tail so the section stays under budget.
  const budget = SKILL_INDEX_MAX_CHARS - lines.join('\n').length - 80
  let used = 0
  let shown = 0
  for (const book of ordered.slice(0, SKILL_INDEX_MAX_BOOKS)) {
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

/** 0..2 core guides, 3 user-installed, 4 remaining built-ins. */
function indexRank(book: ServerStatus): number {
  const core = CORE_RANK.get(book.id)
  if (core !== undefined) return core
  return book.skill?.source === 'builtin' ? 4 : 3
}

function clampChars(value: number | undefined): number {
  const n = Math.trunc(value ?? SKILL_READ_DEFAULT_CHARS)
  if (!Number.isFinite(n) || n <= 0) return SKILL_READ_DEFAULT_CHARS
  return Math.min(n, SKILL_READ_MAX_CHARS)
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').slice(0, 200)
}

export function isPlainId(id: string): boolean {
  return Boolean(id) && id !== '.' && id !== '..' && !/[/\\\0]/.test(id)
}

const WIN_RESERVED_DEVICE =
  /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|CLOCK\$|COM(?:[0-9]|[\u00B9\u00B2\u00B3])|LPT(?:[0-9]|[\u00B9\u00B2\u00B3]))$/

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

function isUnsafeSegment(segment: string): boolean {
  if (hasControlChars(segment)) return true
  if (segment.includes(':')) return true
  if (/[ .]$/.test(segment)) return true
  const stem = segment.split('.')[0]!.replace(/ +$/, '').toUpperCase()
  return WIN_RESERVED_DEVICE.test(stem)
}

/** `a/b/c.md` → ['a','b','c.md']; refuses absolute, `..`, backslash, NUL and Win32 alias segments. */
function splitRelativePath(file: string): string[] {
  if (!file || file.includes('\0') || file.includes('\\')) {
    throw new Error(`非法的 skill 文件路径：${file}`)
  }
  if (file.startsWith('/') || /^[a-zA-Z]:/.test(file)) {
    throw new Error(`skill 文件路径必须是相对路径：${file}`)
  }
  const segments = file.split('/')
  if (segments.some((s) => s === '' || s === '.' || s === '..' || isUnsafeSegment(s))) {
    throw new Error(`非法的 skill 文件路径：${file}`)
  }
  return segments
}
