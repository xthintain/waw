/**
 * The shipped skill books, as an editable surface for the desktop settings page.
 *
 * Three things make this different from a plain file editor:
 *
 * 1. Only builtin books are reachable. The set is `BUILTIN_SKILL_ID_SET` AND a
 *    declaration whose source says builtin, so a user book that happens to share
 *    an id is never listed and never gets an override written beside it.
 * 2. An edit lives in `.edited/SKILL.md` (see skill-book/edits.ts), because the
 *    shipped file is a release asset the next version overwrites.
 * 3. The prompt index reads the hub DECLARATION, not the file. Saving therefore
 *    re-declares the book through `addServer`, which updates the next run's
 *    description while preserving the user's on/off decision.
 */
import type { BuiltinSkillDetail, BuiltinSkillRow, Feed } from './types.js'
import type { FeedCtx } from './api-context.js'
import type { ServerStatus } from '../plugin-hub/types.js'
import {
  BUILTIN_SKILL_ID_SET,
  BUILTIN_SKILL_IDS,
  BUILTIN_SKILLS_VERSION,
} from '../plugin-hub/skill-book/builtin.js'
import { effectiveBookMeta, readSkillText, saveSkillEdit } from '../plugin-hub/skill-book/index.js'
import { parseSkillFrontmatterText, type SkillMeta } from '../plugin-hub/skill-book/frontmatter.js'

export function builtinSkillsApi(
  ctx: FeedCtx,
): Pick<Feed, 'builtinSkills' | 'readBuiltinSkill' | 'saveBuiltinSkill'> {
  /** One save per book at a time; a second window waits instead of racing. */
  const chains = new Map<string, Promise<unknown>>()

  const skillsDir = (): string => ctx.cfg.skillsDir

  const bookStatus = (id: string): ServerStatus | undefined =>
    ctx.kernel.plugins
      .status()
      .find(
        (s) =>
          s.id === id &&
          s.transport === 'file' &&
          s.skill?.source === 'builtin' &&
          BUILTIN_SKILL_ID_SET.has(s.id),
      )

  const snap = (status: ServerStatus): BuiltinSkillDetail | null => {
    try {
      const dir = skillsDir()
      if (!dir) return null
      const base = readSkillText({ skillsDir: dir, id: status.id, base: true })
      const text = readSkillText({ skillsDir: dir, id: status.id })
      const shipped: SkillMeta = parseSkillFrontmatterText(base.text) ?? {}
      const meta = effectiveBookMeta(dir, status.id, {
        name: shipped.name ?? status.id,
        ...(shipped.description ? { description: shipped.description } : {}),
      })
      return {
        id: status.id,
        name: meta.name ?? status.id,
        ...(meta.description ? { description: meta.description } : {}),
        ...(shipped.description ? { descriptionDefault: shipped.description } : {}),
        edited: meta.edited,
        enabled: status.enabled,
        files: status.skill?.files?.length ? status.skill.files : ['SKILL.md'],
        bytes: text.bytes,
        metaWarning: meta.metaWarning,
        baseChanged: meta.baseChanged,
        text: text.text,
        baseText: base.text,
        mtimeMs: text.mtimeMs,
      }
    } catch {
      // A book that cannot be read is not listed; an editor must not offer to
      // overwrite something it just failed to open.
      return null
    }
  }

  const list = (): BuiltinSkillRow[] => {
    const rows: BuiltinSkillRow[] = []
    for (const id of BUILTIN_SKILL_IDS) {
      const status = bookStatus(id)
      if (!status) continue
      const detail = snap(status)
      if (!detail) continue
      const { text: _text, baseText: _base, mtimeMs: _mtime, ...row } = detail
      rows.push(row)
    }
    return rows
  }

  const save = (id: string, text: string): Promise<BuiltinSkillDetail | null> => {
    const prev = chains.get(id) ?? Promise.resolve()
    const run = prev
      // A failed predecessor must not block the next save for this book.
      .catch(() => undefined)
      .then(async () => {
        const hub = ctx.kernel.plugins
        const status = bookStatus(id)
        if (!status) return null
        const dir = skillsDir()
        if (!dir) return null

        const base = readSkillText({ skillsDir: dir, id, base: true })
        saveSkillEdit({
          skillsDir: dir,
          id,
          text,
          baseText: base.text,
          baseVersion: String(BUILTIN_SKILLS_VERSION),
        })

        // Re-declare so the NEXT run's prompt index carries the new description.
        // `addServer` keeps the off-decision and, for a file book, starts nothing.
        const declaration = hub.listServers().find((s) => s.id === id)
        if (declaration?.skill) {
          const shipped: SkillMeta = parseSkillFrontmatterText(base.text) ?? {}
          const meta = effectiveBookMeta(dir, id, {
            name: shipped.name ?? status.id,
            ...(shipped.description ? { description: shipped.description } : {}),
          })
          const { description: _previous, ...skill } = declaration.skill
          hub.addServer({
            ...declaration,
            name: meta.name ?? declaration.name,
            skill: meta.description ? { ...skill, description: meta.description } : skill,
          })
        }

        ctx.emit({ type: 'plugins_updated', ts: Date.now(), reason: 'skill-edit' }, ctx.activeId)
        const after = bookStatus(id)
        return after ? snap(after) : null
      })
    chains.set(
      id,
      run.catch(() => {}),
    )
    return run
  }

  return {
    builtinSkills: list,
    readBuiltinSkill(id) {
      const status = bookStatus(id)
      return status ? snap(status) : null
    },
    saveBuiltinSkill: save,
  }
}
