/**
 * The `.edited/SKILL.md` override layer.
 *
 * The shipped book is a release asset that a version bump overwrites, so an edit
 * has to live beside it and every reader has to prefer it. These cases pin that
 * contract: what a save writes, what a reader sees, what an upgrade does to it,
 * and what the seeder declares afterwards.
 */
import { describe, expect, it } from 'vitest'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  clearSkillEdit,
  effectiveBookMeta,
  hasSkillEdit,
  readSkillEdit,
  saveSkillEdit,
  SkillEditTooLarge,
  SKILL_EDIT_DIR,
} from '../src/plugin-hub/skill-book/edits.js'
import { readSkillFile, readSkillText } from '../src/plugin-hub/skill-book/read.js'
import { readBuiltinBooks } from '../src/plugin-hub/skill-book/builtin.js'
import { ensureBuiltinSkillBooks } from '../src/plugin-hub/skill-book/seed.js'
import { resolveBuiltinSkillsSource } from '../src/plugin-hub/skill-book/builtin.js'
import { PluginStore } from '../src/plugin-hub/store.js'

const sourceDir = resolveBuiltinSkillsSource()

const SHIPPED = '---\nname: demo\ndescription: shipped description\n---\n\n# Demo\n\nshipped body\n'

function book(overrides: { marker?: boolean; text?: string } = {}): {
  skillsDir: string
  id: string
} {
  const skillsDir = mkdtempSync(join(tmpdir(), 'waw-edits-'))
  const id = 'demo'
  const dir = join(skillsDir, id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), overrides.text ?? SHIPPED)
  if (overrides.marker !== false) {
    writeFileSync(join(dir, '.builtin.json'), JSON.stringify({ id, version: 1, seededAt: '' }))
  }
  return { skillsDir, id }
}

describe('saveSkillEdit', () => {
  it('writes an override beside the shipped file and leaves that file untouched', () => {
    const { skillsDir, id } = book()
    const text = '---\nname: demo\ndescription: my description\n---\n\nmy body\n'

    const res = saveSkillEdit({ skillsDir, id, text, baseText: SHIPPED, baseVersion: '6' })

    expect(res).toEqual({ edited: true, cleared: false })
    expect(readFileSync(join(skillsDir, id, 'SKILL.md'), 'utf8')).toBe(SHIPPED)
    expect(readFileSync(join(skillsDir, id, SKILL_EDIT_DIR, 'SKILL.md'), 'utf8')).toBe(text)
    const meta = JSON.parse(readFileSync(join(skillsDir, id, SKILL_EDIT_DIR, 'meta.json'), 'utf8'))
    expect(meta.baseVersion).toBe('6')
    expect(meta.baseSha256).toMatch(/^[0-9a-f]{64}$/)
  })

  it('leaves no temp file behind', () => {
    const { skillsDir, id } = book()
    saveSkillEdit({ skillsDir, id, text: 'x\n', baseText: SHIPPED })
    expect(readdirSync(join(skillsDir, id, SKILL_EDIT_DIR)).sort()).toEqual([
      'SKILL.md',
      'meta.json',
    ])
  })

  it('treats an edit identical to the shipped book as "restore default"', () => {
    const { skillsDir, id } = book()
    saveSkillEdit({ skillsDir, id, text: 'my body\n', baseText: SHIPPED })

    const res = saveSkillEdit({ skillsDir, id, text: SHIPPED, baseText: SHIPPED })
    expect(res).toEqual({ edited: false, cleared: true })
    expect(existsSync(join(skillsDir, id, SKILL_EDIT_DIR))).toBe(false)
    expect(hasSkillEdit(skillsDir, id)).toBe(false)
  })

  it('clears on blank text', () => {
    const { skillsDir, id } = book()
    saveSkillEdit({ skillsDir, id, text: 'my body\n', baseText: SHIPPED })
    expect(saveSkillEdit({ skillsDir, id, text: '  \n\t', baseText: SHIPPED }).cleared).toBe(true)
  })

  it('normalises CRLF before comparing with the shipped text', () => {
    const { skillsDir, id } = book()
    const res = saveSkillEdit({
      skillsDir,
      id,
      text: SHIPPED.replace(/\n/g, '\r\n'),
      baseText: SHIPPED,
    })
    expect(res.edited).toBe(false)
  })

  it('refuses content over the book size ceiling', () => {
    const { skillsDir, id } = book()
    const huge = 'x'.repeat(256 * 1024 + 1)
    expect(() => saveSkillEdit({ skillsDir, id, text: huge, baseText: SHIPPED })).toThrow(
      SkillEditTooLarge,
    )
    expect(hasSkillEdit(skillsDir, id)).toBe(false)
  })

  it('refuses a user book of the same id (no builtin marker)', () => {
    const { skillsDir, id } = book({ marker: false })
    expect(() => saveSkillEdit({ skillsDir, id, text: 'x\n', baseText: SHIPPED })).toThrow(
      /不是内置 skill/,
    )
    expect(existsSync(join(skillsDir, id, SKILL_EDIT_DIR))).toBe(false)
  })

  it('refuses an id that is not a plain directory name', () => {
    const { skillsDir } = book()
    expect(() => saveSkillEdit({ skillsDir, id: '../x', text: 'x\n', baseText: SHIPPED })).toThrow(
      /非法的 skill id/,
    )
  })
})

describe('clearSkillEdit', () => {
  it('is false when there is nothing to remove', () => {
    const { skillsDir, id } = book()
    expect(clearSkillEdit(skillsDir, id)).toBe(false)
  })
})

describe('readSkillText / readSkillFile', () => {
  it('prefers the override for SKILL.md, keeps `base:true` on the shipped text', () => {
    const { skillsDir, id } = book()
    const text = '---\nname: demo\ndescription: mine\n---\n\nmine\n'
    saveSkillEdit({ skillsDir, id, text, baseText: SHIPPED })

    expect(readSkillText({ skillsDir, id })).toMatchObject({ text, edited: true })
    expect(readSkillText({ skillsDir, id, base: true })).toMatchObject({
      text: SHIPPED,
      edited: false,
    })
    expect(readSkillFile({ skillsDir, id })).toMatchObject({
      content: text,
      file: 'SKILL.md',
      edited: true,
    })
  })

  it('falls back to the shipped file once the override is cleared', () => {
    const { skillsDir, id } = book()
    saveSkillEdit({ skillsDir, id, text: 'x\n', baseText: SHIPPED })
    clearSkillEdit(skillsDir, id)
    expect(readSkillFile({ skillsDir, id })).toMatchObject({ content: SHIPPED, edited: false })
  })

  it('does not override a non-SKILL.md file read', () => {
    const { skillsDir, id } = book()
    writeFileSync(join(skillsDir, id, 'notes.md'), 'notes\n')
    saveSkillEdit({ skillsDir, id, text: 'x\n', baseText: SHIPPED })
    expect(readSkillFile({ skillsDir, id, file: 'notes.md' })).toMatchObject({
      content: 'notes\n',
      edited: false,
    })
  })
})

describe('effectiveBookMeta', () => {
  it('reads name and description out of the edit', () => {
    const { skillsDir, id } = book()
    saveSkillEdit({
      skillsDir,
      id,
      text: '---\nname: Demo Renamed\ndescription: my description\n---\nbody\n',
      baseText: SHIPPED,
    })
    expect(
      effectiveBookMeta(skillsDir, id, { name: 'demo', description: 'fallback' }),
    ).toMatchObject({
      name: 'Demo Renamed',
      description: 'my description',
      edited: true,
      metaWarning: false,
      baseChanged: false,
    })
  })

  it('warns and falls back when the edit has no frontmatter', () => {
    const { skillsDir, id } = book()
    saveSkillEdit({ skillsDir, id, text: '# Just a body\n', baseText: SHIPPED })
    expect(
      effectiveBookMeta(skillsDir, id, { name: 'demo', description: 'fallback' }),
    ).toMatchObject({
      name: 'demo',
      description: 'shipped description',
      metaWarning: true,
      edited: true,
    })
  })

  it('reports baseChanged after the shipped book is rewritten', () => {
    const { skillsDir, id } = book()
    saveSkillEdit({ skillsDir, id, text: 'x\n', baseText: SHIPPED })
    writeFileSync(join(skillsDir, id, 'SKILL.md'), `${SHIPPED}\nnew section\n`)
    expect(effectiveBookMeta(skillsDir, id, { name: 'demo' }).baseChanged).toBe(true)
  })

  it('is not edited when there is no override', () => {
    const { skillsDir, id } = book()
    expect(effectiveBookMeta(skillsDir, id, { name: 'demo' })).toMatchObject({
      edited: false,
      baseChanged: false,
    })
  })
})

describe('seeding with an override', () => {
  it('keeps the override across an upgrade and declares its description', () => {
    if (!sourceDir) throw new Error('the repo must ship tui/skills')
    const root = mkdtempSync(join(tmpdir(), 'waw-builtin-edit-'))
    const skillsDir = join(root, 'skills')
    const storePath = join(root, 'plugins.json')
    ensureBuiltinSkillBooks({ skillsDir, storePath, sourceDir })

    const id = 'waw-tools'
    const shipped = readFileSync(join(skillsDir, id, 'SKILL.md'), 'utf8')
    saveSkillEdit({
      skillsDir,
      id,
      text: '---\nname: waw-tools\ndescription: my tuned description\n---\n\nMy body.\n',
      baseText: shipped,
    })

    // Simulate an upgrade rewriting the shipped files.
    writeFileSync(
      join(skillsDir, id, '.builtin.json'),
      JSON.stringify({ id, version: -1, seededAt: '' }),
    )
    ensureBuiltinSkillBooks({ skillsDir, storePath, sourceDir })

    expect(readSkillText({ skillsDir, id })).toMatchObject({
      text: '---\nname: waw-tools\ndescription: my tuned description\n---\n\nMy body.\n',
      edited: true,
    })
    expect(new PluginStore(storePath).get(id)?.skill?.description).toBe('my tuned description')
    // Extras of the shipped book still updated underneath.
    expect(readBuiltinBooks(sourceDir).find((b) => b.id === id)!.text).not.toContain('My body.')
  })

  it('does not list `.edited/` among the book files', () => {
    if (!sourceDir) throw new Error('the repo must ship tui/skills')
    const root = mkdtempSync(join(tmpdir(), 'waw-builtin-files-'))
    const skillsDir = join(root, 'skills')
    ensureBuiltinSkillBooks({ skillsDir, storePath: join(root, 'plugins.json'), sourceDir })
    const shipped = readFileSync(join(skillsDir, 'waw-tools', 'SKILL.md'), 'utf8')
    saveSkillEdit({ skillsDir, id: 'waw-tools', text: 'x\n', baseText: shipped })
    const files = readBuiltinBooks(skillsDir).find((b) => b.id === 'waw-tools')!.files
    expect(files).not.toContain(`${SKILL_EDIT_DIR}/SKILL.md`)
    expect(readSkillEdit(skillsDir, 'waw-tools')?.text).toBe('x\n')
  })
})
