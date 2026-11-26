/**
 * skill::read's implementation: one file out of one book, never out of the root.
 *
 * The model reaches `<skillsDir>` only through this function, so every case here
 * is a containment case: a book must not be able to hand back a file that lives
 * outside its own directory.
 */
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  readSkillFile,
  SKILL_FILE_MAX_BYTES,
  SKILL_READ_MAX_CHARS,
} from '../src/plugin-hub/skill-book/read.js'

let skillsDir: string

beforeEach(() => {
  skillsDir = mkdtempSync(join(tmpdir(), 'waw-skill-read-'))
  const book = join(skillsDir, 'pdf')
  mkdirSync(join(book, 'references'), { recursive: true })
  writeFileSync(join(book, 'SKILL.md'), '---\nname: pdf\n---\n# PDF\n')
  writeFileSync(join(book, 'references', 'forms.md'), 'fill the form')
})

describe('readSkillFile', () => {
  it('reads SKILL.md by default', () => {
    const res = readSkillFile({ skillsDir, id: 'pdf' })
    expect(res).toMatchObject({ id: 'pdf', file: 'SKILL.md', truncated: false })
    expect(res.content).toContain('# PDF')
  })

  it('reads a nested file and reports it relative to the book root', () => {
    const res = readSkillFile({ skillsDir, id: 'pdf', file: 'references/forms.md' })
    expect(res.file).toBe('references/forms.md')
    expect(res.content).toBe('fill the form')
  })

  it('truncates at maxChars and says so', () => {
    const res = readSkillFile({ skillsDir, id: 'pdf', maxChars: 5 })
    expect(res.content).toHaveLength(5)
    expect(res.truncated).toBe(true)
  })

  it('clamps maxChars to the hard cap', () => {
    writeFileSync(join(skillsDir, 'pdf', 'long.md'), 'x'.repeat(SKILL_READ_MAX_CHARS + 100))
    const res = readSkillFile({ skillsDir, id: 'pdf', file: 'long.md', maxChars: 10_000_000 })
    expect(res.content).toHaveLength(SKILL_READ_MAX_CHARS)
    expect(res.truncated).toBe(true)
  })

  it.each(['../outside.md', '/etc/passwd', 'references/../../outside.md', 'a\\b.md', 'a//b.md'])(
    'refuses an unsafe path: %s',
    (file) => {
      expect(() => readSkillFile({ skillsDir, id: 'pdf', file })).toThrow()
    },
  )

  it('refuses an id that is not a single path segment', () => {
    expect(() => readSkillFile({ skillsDir, id: '../pdf' })).toThrow('非法的 skill id')
  })

  it('refuses a file that is too large instead of truncating it', () => {
    writeFileSync(join(skillsDir, 'pdf', 'huge.md'), 'x'.repeat(SKILL_FILE_MAX_BYTES + 1))
    expect(() => readSkillFile({ skillsDir, id: 'pdf', file: 'huge.md' })).toThrow('过大')
  })

  // A directory/file symlink needs Developer Mode or elevation on Windows; the
  // containment check it exercises is platform-neutral and covered on POSIX CI.
  it.skipIf(process.platform === 'win32')('refuses a symlink that points outside the book', () => {
    const outside = join(mkdtempSync(join(tmpdir(), 'waw-skill-outside-')), 'secret.md')
    writeFileSync(outside, 'secret')
    symlinkSync(outside, join(skillsDir, 'pdf', 'escape.md'))
    expect(() => readSkillFile({ skillsDir, id: 'pdf', file: 'escape.md' })).toThrow('目录之外')
  })

  it('fails for an unknown book', () => {
    expect(() => readSkillFile({ skillsDir, id: 'ghost' })).toThrow()
  })
})
