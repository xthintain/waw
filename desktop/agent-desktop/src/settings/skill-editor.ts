/**
 * The builtin skill library, as Settings lists and edits it.
 *
 * Only counting and comparing lives here; the panel decides how to draw a row.
 * The one rule worth spelling out: the editor holds a WHOLE `SKILL.md`
 * (frontmatter + body), so "dirty" is a document comparison, and the byte
 * ceiling is the host's file ceiling — a draft that cannot be saved must say so
 * before the user presses save.
 */
export type SkillRowLike = {
  id: string
  name: string
  description?: string
  edited?: boolean
  enabled?: boolean
  bytes?: number
  metaWarning?: boolean
  baseChanged?: boolean
}

export type SkillBadge = 'edited' | 'disabled' | 'baseChanged' | 'metaWarning'

/** Mirrors the host's `SKILL_FILE_MAX_BYTES`. */
export const SKILL_FILE_MAX_BYTES = 256 * 1024
/** Mirrors the host's polish input ceiling (the BODY, not the whole document). */
export const SKILL_POLISH_MAX_CHARS = 48_000

export function filterSkillRows<T extends SkillRowLike>(rows: readonly T[], query: string): T[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...rows]
  return rows.filter((row) =>
    [row.id, row.name, row.description ?? ''].join(' ').toLowerCase().includes(q),
  )
}

/** How many books carry an override (the panel's header count). */
export function editedSkillCount(rows: readonly { edited?: boolean }[]): number {
  return rows.filter((row) => row.edited === true).length
}

/**
 * True when the draft says something the saved document does not.
 *
 * CRLF is normalised because the host normalises it on save: opening a book and
 * pressing save without typing must not count as an edit (the host would treat
 * it as identical and clear the override).
 */
export function skillDraftDirty(draft: string, saved: string): boolean {
  return normalize(draft) !== normalize(saved)
}

function normalize(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .trimEnd()
}

/** The Markdown body, without the leading `---` block. */
export function skillBody(text: string): string {
  const m = /^---\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n?/.exec(text)
  return m ? text.slice(m[0].length) : text
}

/** Polish needs a non-empty body; the whole document may be longer. */
export function canPolishSkill(draft: string): boolean {
  const body = skillBody(draft).trim()
  return body.length > 0 && body.length <= SKILL_POLISH_MAX_CHARS
}

/** Whether the book being edited survived the panel's search. */
export function isSkillVisible(id: string | null, rows: readonly { id: string }[]): boolean {
  if (!id) return true
  return rows.some((row) => row.id === id)
}

/** UTF-8 size of the draft, which is what the host's ceiling counts. */
export function skillByteLength(text: string): number {
  return new TextEncoder().encode(text).length
}

export function overSkillByteLimit(bytes: number): boolean {
  return bytes > SKILL_FILE_MAX_BYTES
}

/** The chips a row shows, in a stable order. */
export function skillBadges(row: SkillRowLike): SkillBadge[] {
  const badges: SkillBadge[] = []
  if (row.edited) badges.push('edited')
  if (row.enabled === false) badges.push('disabled')
  if (row.baseChanged) badges.push('baseChanged')
  if (row.metaWarning) badges.push('metaWarning')
  return badges
}

export const SKILL_BADGE_LABELS: Record<SkillBadge, string> = {
  edited: '已改',
  disabled: '已关闭',
  baseChanged: '内置版已更新',
  metaWarning: 'frontmatter 无效',
}
