import { describe, expect, it } from 'vitest'
import {
  classifySkillRef,
  normalizeSubdir,
  parseClawhubRef,
  parseGithubRef,
} from '../src/plugin-hub/skill-book/refs'

describe('parseGithubRef', () => {
  it('parses owner/repo, subdir and ref', () => {
    expect(parseGithubRef('acme/skills')).toMatchObject({
      owner: 'acme',
      repo: 'skills',
      installRef: 'acme/skills',
    })
    expect(parseGithubRef('acme/skills/skills/pdf@main')).toMatchObject({
      owner: 'acme',
      repo: 'skills',
      subdir: 'skills/pdf',
      ref: 'main',
      installRef: 'acme/skills/skills/pdf@main',
    })
    expect(parseGithubRef('gh:acme/skills')).toMatchObject({ owner: 'acme', repo: 'skills' })
  })

  it('parses full URLs and strips .git', () => {
    expect(parseGithubRef('https://github.com/acme/skills.git')).toMatchObject({
      owner: 'acme',
      repo: 'skills',
    })
    expect(parseGithubRef('https://github.com/acme/skills/tree/dev/skills/pdf')).toMatchObject({
      owner: 'acme',
      repo: 'skills',
      ref: 'dev',
      subdir: 'skills/pdf',
    })
  })

  it('lets explicit version/subdir override the ref', () => {
    expect(
      parseGithubRef('acme/skills@old', { version: 'new', subdir: 'books/pdf' }),
    ).toMatchObject({ ref: 'new', subdir: 'books/pdf' })
  })

  it('rejects malformed and unsafe refs', () => {
    expect(() => parseGithubRef('')).toThrow(/required/)
    expect(() => parseGithubRef('acme')).toThrow(/owner\/repo/)
    expect(() => parseGithubRef('acme/skills', { subdir: '../etc' })).toThrow(/subdir/)
  })
})

describe('normalizeSubdir', () => {
  it('trims separators and rejects unsafe segments', () => {
    expect(normalizeSubdir('/skills/pdf/')).toBe('skills/pdf')
    expect(normalizeSubdir('')).toBeUndefined()
    expect(() => normalizeSubdir('a\\b')).toThrow(/subdir/)
    expect(() => normalizeSubdir('a/../b')).toThrow(/subdir/)
  })
})

describe('parseClawhubRef', () => {
  it('parses owner/slug, prefix and page URL', () => {
    expect(parseClawhubRef('awspace/pdf')).toMatchObject({
      owner: 'awspace',
      slug: 'pdf',
      installRef: 'awspace/pdf',
    })
    expect(parseClawhubRef('clawhub:awspace/pdf').installRef).toBe('awspace/pdf')
    const fromUrl = parseClawhubRef('https://clawhub.ai/awspace/skills/pdf')
    expect(fromUrl).toMatchObject({ owner: 'awspace', slug: 'pdf' })
    expect(fromUrl.pageUrl).toContain('/awspace/skills/pdf')
  })

  it('rejects invalid refs', () => {
    expect(() => parseClawhubRef('')).toThrow(/required/)
    expect(() => parseClawhubRef('awspace')).toThrow(/owner\/slug/)
    expect(() => parseClawhubRef('awspace/pdf/extra')).toThrow(/owner\/slug/)
    expect(() => parseClawhubRef('../etc/passwd')).toThrow()
  })
})

describe('classifySkillRef', () => {
  it('routes by prefix and shape', () => {
    expect(classifySkillRef('clawhub:awspace/pdf')).toBe('clawhub')
    expect(classifySkillRef('https://clawhub.ai/a/skills/b')).toBe('clawhub')
    expect(classifySkillRef('acme/skills')).toBe('github')
    expect(classifySkillRef('gh:acme/skills')).toBe('github')
    expect(classifySkillRef('https://github.com/acme/skills')).toBe('github')
    expect(classifySkillRef('browser-use-mcp')).toBe('npm')
    expect(classifySkillRef('@scope/pkg')).toBe('npm')
  })
})
