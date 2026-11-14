import { describe, expect, it } from 'vitest'
import {
  formatSkillBooksSection,
  listSkillBooks,
  readSkillBook,
  resetSkillBooksDirCache,
} from '../src/business/prompts/skill-books'
import { skillReadHandler } from '../src/business/tools/builtin/skill-book.tool'
import type { ToolContext } from '../src/business/tools/surface/tool-registry'

const ctx: ToolContext = {
  requestId: 'test',
  signal: new AbortController().signal,
}

describe('随包技能书', () => {
  it('能在仓库布局下定位并列出书', () => {
    resetSkillBooksDirCache()
    const books = listSkillBooks()
    const ids = books.map((b) => b.id)
    expect(ids).toContain('waw-stage-locate')
    expect(ids).toContain('waw-stage-implement')
    expect(ids).toContain('waw-stage-verify')
    expect(ids).toContain('waw-tools')
    expect(formatSkillBooksSection()).toContain('`waw-stage-locate`')
  })

  it('按 id 返回 SKILL.md 正文', () => {
    const result = readSkillBook('waw-stage-locate')
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.book.id).toBe('waw-stage-locate')
      expect(result.text).toContain('# 阶段一')
      expect(result.text).toContain('cmd::plan::update_todo')
    }
  })

  it('未知 id 与路径穿越都被拒绝', () => {
    const unknown = readSkillBook('no-such-book')
    expect(unknown.ok).toBe(false)
    if (!unknown.ok) expect(unknown.error).toContain('unknown skill id')

    for (const bad of ['../package', '/etc/passwd', 'Waw_Book', '']) {
      const res = readSkillBook(bad)
      expect(res.ok, bad).toBe(false)
    }
  })

  it('handler 成功返回正文，失败返回 isError', async () => {
    const ok = await skillReadHandler({ id: 'waw-stage-verify' }, ctx)
    expect(ok.isError).toBeUndefined()
    expect(ok.content[0]?.type).toBe('text')
    if (ok.content[0]?.type === 'text') expect(ok.content[0].text).toContain('# 阶段三')

    const bad = await skillReadHandler({ id: 'nope' }, ctx)
    expect(bad.isError).toBe(true)
  })
})
