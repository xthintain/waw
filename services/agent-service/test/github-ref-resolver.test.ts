import { describe, expect, it } from 'vitest'
import { normalizeSubdir, parseGithubRef } from '../src/business/plugin-hub/github-ref-resolver'

describe('github-ref-resolver', () => {
  it('解析 owner/repo', () => {
    expect(parseGithubRef('anthropics/skills')).toMatchObject({
      owner: 'anthropics',
      repo: 'skills',
      installRef: 'anthropics/skills',
    })
  })

  it('解析 owner/repo[/subdir][@ref] 并可回读', () => {
    const parsed = parseGithubRef('acme/books/skills/pdf@v1.2.0')
    expect(parsed).toMatchObject({
      owner: 'acme',
      repo: 'books',
      ref: 'v1.2.0',
      subdir: 'skills/pdf',
      installRef: 'acme/books/skills/pdf@v1.2.0',
    })
    expect(parseGithubRef(parsed.installRef)).toMatchObject({
      ref: 'v1.2.0',
      subdir: 'skills/pdf',
    })
    // ref 本身含 `/` 时整体回读
    expect(parseGithubRef('acme/books@feature/x')).toMatchObject({ ref: 'feature/x' })
    expect(parseGithubRef('acme/books@feature/x').installRef).toBe('acme/books@feature/x')
  })

  it('解析完整 URL（tree 分支 + 子目录、.git 后缀）', () => {
    expect(
      parseGithubRef('https://github.com/acme/books.git/tree/main/skills/pdf?plain=1'),
    ).toMatchObject({
      owner: 'acme',
      repo: 'books',
      ref: 'main',
      subdir: 'skills/pdf',
    })
    expect(parseGithubRef('https://github.com/acme/books')).toMatchObject({
      owner: 'acme',
      repo: 'books',
    })
  })

  it('overrides 优先于 ref 内的 version / subdir', () => {
    expect(
      parseGithubRef('acme/books/skills/a@old', { version: 'new', subdir: 'skills/b' }),
    ).toMatchObject({ ref: 'new', subdir: 'skills/b' })
  })

  it('gh: 前缀与 .git 后缀', () => {
    expect(parseGithubRef('gh:acme/books.git')).toMatchObject({ owner: 'acme', repo: 'books' })
  })

  it('拒绝非法输入', () => {
    expect(() => parseGithubRef('')).toThrow(/required/)
    expect(() => parseGithubRef('onlyowner')).toThrow(/owner\/repo/)
    expect(() => parseGithubRef('acme/bo oks')).toThrow(/invalid GitHub owner\/repo/)
    expect(() => normalizeSubdir('../etc')).toThrow(/invalid subdir/)
    expect(() => normalizeSubdir('a\\b')).toThrow(/invalid subdir/)
    expect(normalizeSubdir('/skills/pdf/')).toBe('skills/pdf')
  })
})
