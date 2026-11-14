/**
 * Per-book override for a builtin skill book.
 *
 * The shipped `SKILL.md` is a release asset: a version bump rewrites it in place
 * (`seed.ts` → `overwrite()`). So a user's edit never lands there. It is written
 * to `<book>/.edited/SKILL.md` instead, which `readSkillFile` resolves first
 * without any caller having to know this layer exists.
 *
 * `.edited/` is ours alone: the seeder only writes shipped file names, so it is
 * never touched by an upgrade, and deleting the directory is a complete rollback.
 *
 * `meta.json` records the shipped text the edit was based on, so the desktop can
 * say "the builtin version changed" after an upgrade instead of quietly keeping
 * an edit written against an older book.
 */
import { createHash, randomBytes } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, sep } from 'node:path'
import { parseSkillFrontmatterText, type SkillMeta } from './frontmatter.js'
import { SKILL_EDIT_DIR, SKILL_FILE_MAX_BYTES, isPlainId } from './read.js'

export { SKILL_EDIT_DIR }

const MARKER = '.builtin.json'
const MAIN = 'SKILL.md'
const META = 'meta.json'

/** The edit is larger than a book file may be. `bytes` is the UTF-8 size. */
export class SkillEditTooLarge extends Error {
  constructor(readonly bytes: number) {
    super(`skill 内容过大：${Math.ceil(bytes / 1024)} KiB > ${SKILL_FILE_MAX_BYTES / 1024} KiB`)
    this.name = 'SkillEditTooLarge'
  }
}

export interface SkillEditMeta {
  /** sha256 of the shipped `SKILL.md` the edit was written against. */
  baseSha256: string
  /** The seeded book version at save time; informational. */
  baseVersion: string
  savedAt: string
}

export interface SkillEdit {
  text: string
  meta: SkillEditMeta | null
  bytes: number
  mtimeMs: number
}

export interface SaveSkillEditRequest {
  skillsDir: string
  id: string
  text: string
  /** Current shipped text; an edit identical to it is cleared, not stored. */
  baseText: string
  baseVersion?: string
}

export interface SaveSkillEditResult {
  /** True when an override exists after this call. */
  edited: boolean
  /** True when the call removed an existing override. */
  cleared: boolean
}

/**
 * Write (or clear) the override for one builtin book.
 *
 * Blank text and text equal to the shipped book both mean "back to the builtin",
 * so the list never shows `已改` for a book that reads exactly like the original.
 */
export function saveSkillEdit(req: SaveSkillEditRequest): SaveSkillEditResult {
  const book = requireBuiltinBook(req.skillsDir, req.id)
  const text = req.text.replace(/\r\n/g, '\n')
  if (!text.trim() || text.trim() === req.baseText.replace(/\r\n/g, '\n').trim()) {
    return { edited: false, cleared: clearSkillEdit(req.skillsDir, req.id) }
  }

  const bytes = Buffer.byteLength(text, 'utf8')
  if (bytes > SKILL_FILE_MAX_BYTES) throw new SkillEditTooLarge(bytes)

  const dir = join(book, SKILL_EDIT_DIR)
  mkdirSync(dir, { recursive: true })
  const tmp = join(dir, `${MAIN}.tmp-${randomBytes(4).toString('hex')}`)
  try {
    writeFileSync(tmp, text, 'utf8')
    renameSync(tmp, join(dir, MAIN))
  } catch (err) {
    try {
      rmSync(tmp, { force: true })
    } catch {
      // Leaving a `.tmp-*` behind is harmless: nothing reads it.
    }
    throw err
  }

  const meta: SkillEditMeta = {
    baseSha256: sha256(req.baseText),
    savedAt: new Date().toISOString(),
    ...(req.baseVersion ? { baseVersion: req.baseVersion } : { baseVersion: '' }),
  }
  // meta.json is advisory: a failed write must not fail a save that already landed.
  try {
    writeFileSync(join(dir, META), `${JSON.stringify(meta, null, 2)}\n`, 'utf8')
  } catch {
    // The edit still applies; only "builtin changed" becomes unknown.
  }
  return { edited: true, cleared: false }
}

/** Remove the override. Returns true when something was actually removed. */
export function clearSkillEdit(skillsDir: string, id: string): boolean {
  const book = requireBuiltinBook(skillsDir, id)
  const dir = join(book, SKILL_EDIT_DIR)
  if (!existsSync(dir)) return false
  try {
    rmSync(dir, { recursive: true, force: true })
    return true
  } catch {
    return false
  }
}

/** The stored override, or null when the book reads from its shipped copy. */
export function readSkillEdit(skillsDir: string, id: string): SkillEdit | null {
  const book = requireBuiltinBook(skillsDir, id)
  const target = join(book, SKILL_EDIT_DIR, MAIN)
  if (!existsSync(target)) return null
  const stat = statSync(target)
  if (!stat.isFile()) return null
  const bytes = stat.size
  if (bytes > SKILL_FILE_MAX_BYTES) throw new SkillEditTooLarge(bytes)
  return {
    text: readFileSync(target, 'utf8'),
    meta: readMeta(join(book, SKILL_EDIT_DIR, META)),
    bytes,
    mtimeMs: stat.mtimeMs,
  }
}

export function hasSkillEdit(skillsDir: string, id: string): boolean {
  try {
    return readSkillEdit(skillsDir, id) !== null
  } catch {
    return false
  }
}

export interface EffectiveBookMeta extends SkillMeta {
  edited: boolean
  /** The edit has no usable frontmatter, so the shipped description is used. */
  metaWarning: boolean
  /** The shipped book changed since the edit was saved. */
  baseChanged: boolean
}

/**
 * The name/description the book should be declared with right now.
 *
 * An edit that loses its frontmatter is still a valid body edit, so it is not
 * rejected: the shipped description stays in the prompt index while the body the
 * model reads is the edited one.
 */
export function effectiveBookMeta(
  skillsDir: string,
  id: string,
  fallback: SkillMeta,
): EffectiveBookMeta {
  const shipped = readShippedMeta(skillsDir, id)
  const base = { ...fallback, ...(shipped ?? {}) }
  const edit = readSkillEdit(skillsDir, id)
  if (!edit) {
    return { ...base, edited: false, metaWarning: false, baseChanged: false }
  }
  const parsed = parseSkillFrontmatterText(edit.text)
  const shippedNow = readShippedText(skillsDir, id)
  return {
    ...base,
    ...(parsed?.name ? { name: parsed.name } : {}),
    ...(parsed?.description ? { description: parsed.description } : {}),
    edited: true,
    // No usable description means the prompt index keeps the shipped one; the
    // desktop says so rather than pretending the edit is fully in effect.
    metaWarning: !parsed?.description,
    baseChanged: Boolean(
      edit.meta?.baseSha256 && shippedNow !== null && edit.meta.baseSha256 !== sha256(shippedNow),
    ),
  }
}

/** The book's directory, fenced: a direct child of the root, and ours. */
function requireBuiltinBook(skillsDir: string, id: string): string {
  if (!isPlainId(id)) throw new Error(`非法的 skill id：${id}`)
  const root = chopSep(realpathSync(skillsDir))
  const book = realpathSync(join(root, id))
  if (book === root || dirname(book) !== root) {
    throw new Error(`拒绝访问 skills 目录之外的路径：${id}`)
  }
  if (!existsSync(join(book, MARKER))) {
    throw new Error(`不是内置 skill：${id}`)
  }
  return book
}

function readShippedText(skillsDir: string, id: string): string | null {
  try {
    return readFileSync(join(realpathSync(skillsDir), id, MAIN), 'utf8')
  } catch {
    return null
  }
}

function readShippedMeta(skillsDir: string, id: string): SkillMeta | null {
  const text = readShippedText(skillsDir, id)
  return text === null ? null : parseSkillFrontmatterText(text)
}

function readMeta(path: string): SkillEditMeta | null {
  if (!existsSync(path)) return null
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<SkillEditMeta>
    return {
      baseSha256: String(parsed.baseSha256 ?? ''),
      baseVersion: String(parsed.baseVersion ?? ''),
      savedAt: String(parsed.savedAt ?? ''),
    }
  } catch {
    return null
  }
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** realpath drops the trailing separator it can keep on a root path. */
function chopSep(path: string): string {
  return path.endsWith(sep) && path.length > 1 ? path.slice(0, -1) : path
}
