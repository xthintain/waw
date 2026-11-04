import { describe, expect, it } from 'vitest'
import {
  canInstall,
  clampLimit,
  directRef,
  isGithubPreview,
  marketQueryReady,
  pickSubdir,
  previewSummary,
  previewTitle,
  subdirOptions,
} from './skill-market'
import type { TuiClawhubSkillPreview, TuiGithubSkillPreview } from '../agent/tui-types'

const github = (over: Partial<TuiGithubSkillPreview> = {}): TuiGithubSkillPreview => ({
  name: 'pdf',
  description: 'PDFs',
  files: ['SKILL.md', 'reference.md'],
  fullName: 'acme/skills',
  defaultBranch: 'main',
  stars: 42,
  license: 'MIT',
  skillCandidates: [],
  subdirs: [
    { dir: 'skills', hasSkills: true, hasSkillMd: false },
    { dir: 'skills/pdf', hasSkills: true, hasSkillMd: true },
    { dir: 'skills/docx', hasSkills: true, hasSkillMd: true },
    { dir: 'docs', hasSkills: false, hasSkillMd: false },
  ],
  ...over,
})

/** A repository whose root is not a book: several books live one level down. */
const multiBook = (over: Partial<TuiGithubSkillPreview> = {}): TuiGithubSkillPreview =>
  github({ files: ['README.md'], name: 'skills', ...over })

const clawhub = (over: Partial<TuiClawhubSkillPreview> = {}): TuiClawhubSkillPreview => ({
  name: 'pdf',
  files: ['SKILL.md'],
  owner: 'awspace',
  slug: 'pdf',
  installRef: 'awspace/pdf',
  url: 'https://clawhub.ai/awspace/skills/pdf',
  version: '0.1.0',
  downloads: 12,
  stars: 3,
  suspicious: false,
  ...over,
})

describe('clampLimit', () => {
  it('defaults and clamps to 1..30', () => {
    expect(clampLimit(undefined)).toBe(10)
    expect(clampLimit('abc')).toBe(10)
    expect(clampLimit(0)).toBe(10)
    expect(clampLimit(99)).toBe(30)
    expect(clampLimit(7.8)).toBe(7)
  })
})

describe('marketQueryReady', () => {
  it('needs two non-space characters', () => {
    expect(marketQueryReady(' p ')).toBe(false)
    expect(marketQueryReady('pd')).toBe(true)
  })
})

describe('canInstall', () => {
  it('refuses without a preview, while busy, or with no files', () => {
    expect(canInstall(null, false)).toBe(false)
    expect(canInstall(github(), true)).toBe(false)
    expect(canInstall(github({ files: [] }), false)).toBe(false)
  })

  it('refuses a suspicious ClawHub skill', () => {
    expect(canInstall(clawhub({ suspicious: true }), false)).toBe(false)
    expect(canInstall(clawhub(), false)).toBe(true)
    expect(canInstall(github(), false)).toBe(true)
  })
})

describe('preview facts', () => {
  it('titles GitHub by full name and ClawHub by owner/slug', () => {
    expect(previewTitle(github())).toBe('acme/skills')
    expect(previewTitle(clawhub())).toBe('awspace/pdf')
  })

  it('summarises only the facts that exist', () => {
    expect(previewSummary(github())).toBe('2 个文件 · ★ 42 · MIT')
    expect(previewSummary(clawhub())).toBe('1 个文件 · v0.1.0 · ★ 3 · ↓ 12')
  })

  it('tells the two previews apart', () => {
    expect(isGithubPreview(github())).toBe(true)
    expect(isGithubPreview(clawhub())).toBe(false)
  })
})

describe('subdirectory choice', () => {
  it('keeps the root when the root itself is a book', () => {
    expect(pickSubdir(github())).toBe('')
  })

  it('preselects a real book root, not a container directory', () => {
    expect(pickSubdir(multiBook())).toBe('skills/docx')
    expect(
      pickSubdir(
        multiBook({
          subdirs: [
            { dir: 'skills', hasSkills: true, hasSkillMd: false },
            { dir: 'skills/pdf', hasSkills: true, hasSkillMd: true },
          ],
        }),
      ),
    ).toBe('skills/pdf')
  })

  it('falls back to the old container flag when a host omits hasSkillMd', () => {
    expect(
      pickSubdir(
        multiBook({
          subdirs: [
            { dir: 'skills', hasSkills: true },
            { dir: 'skills/pdf', hasSkills: true },
          ],
        }),
      ),
    ).toBe('skills')
  })

  it('falls back to the repository root when nothing is marked', () => {
    expect(pickSubdir(multiBook({ subdirs: [] }))).toBe('')
    expect(pickSubdir(multiBook({ subdirs: [{ dir: 'a', hasSkills: false }] }))).toBe('')
  })

  it('offers the root plus every book root, skipping containers', () => {
    expect(subdirOptions(multiBook())).toEqual([
      { value: '', label: '仓库根目录' },
      { value: 'skills/docx', label: 'skills/docx' },
      { value: 'skills/pdf', label: 'skills/pdf' },
    ])
  })
})

describe('directRef', () => {
  it('accepts owner/repo and owner/repo/subdir for GitHub', () => {
    expect(directRef('anthropics/skills', 'github')).toMatchObject({
      source: 'github',
      installRef: 'anthropics/skills',
      name: 'skills',
    })
    expect(directRef('anthropics/skills/skills/pdf', 'github')?.installRef).toBe(
      'anthropics/skills/skills/pdf',
    )
  })

  it('accepts owner/slug for ClawHub, but no deeper path', () => {
    expect(directRef('awspace/pdf', 'clawhub')?.installRef).toBe('awspace/pdf')
    expect(directRef('awspace/pdf/extra', 'clawhub')).toBeNull()
  })

  it('rejects plain searches and unsafe paths', () => {
    expect(directRef('pdf', 'github')).toBeNull()
    expect(directRef('', 'github')).toBeNull()
    expect(directRef('a/../b', 'github')).toBeNull()
    expect(directRef('a/b c', 'github')).toBeNull()
    expect(directRef('a/b/c/d/e/f', 'github')).toBeNull()
  })
})
