/**
 * The `## Installed skills` prompt section.
 *
 * It is an INDEX, not the books: disabled books are parked and must not appear,
 * and the section has to stay small however many books are installed.
 */
import { describe, expect, it } from 'vitest'
import {
  formatSkillPromptSection,
  SKILL_INDEX_MAX_BOOKS,
  SKILL_INDEX_MAX_CHARS,
} from '../src/plugin-hub/skill-book/read.js'
import type { ServerStatus } from '../src/plugin-hub/types.js'

function status(id: string, over: Partial<ServerStatus> = {}): ServerStatus {
  return {
    id,
    name: id,
    state: 'active',
    transport: 'file',
    toolCount: 0,
    pids: [],
    enabled: true,
    origin: 'skill',
    skill: { source: 'clawhub', ref: `awspace/${id}`, description: `${id} book` },
    ...over,
  }
}

describe('formatSkillPromptSection', () => {
  it('is empty when no skill is installed', () => {
    expect(formatSkillPromptSection([])).toBe('')
    expect(formatSkillPromptSection([status('x', { skill: undefined })])).toBe('')
  })

  it('lists installed books with their id and source', () => {
    const text = formatSkillPromptSection([status('pdf')])
    expect(text).toContain('## Installed skills')
    expect(text).toContain('skill::read')
    expect(text).toContain('pdf (id: pdf) — pdf book [clawhub]')
  })

  it('labels a shipped book as builtin, so the model knows it is not the user’s', () => {
    const text = formatSkillPromptSection([
      status('waw-tools', { skill: { source: 'builtin', ref: 'waw-tui/builtin' } }),
    ])
    expect(text).toContain('waw-tools (id: waw-tools) [builtin]')
  })

  it('omits disabled books', () => {
    const text = formatSkillPromptSection([status('pdf'), status('parked', { enabled: false })])
    expect(text).toContain('pdf')
    expect(text).not.toContain('parked')
  })

  it('caps the number of listed books and counts the rest', () => {
    const many = Array.from({ length: SKILL_INDEX_MAX_BOOKS + 10 }, (_, i) =>
      status(`s${String(i).padStart(2, '0')}`),
    )
    const text = formatSkillPromptSection(many)
    const bullets = text.split('\n').filter((l) => l.startsWith('- s'))
    expect(bullets).toHaveLength(SKILL_INDEX_MAX_BOOKS)
    expect(text).toContain('另有 10 个')
  })

  it('stays within its character budget even with long descriptions', () => {
    const long = Array.from({ length: SKILL_INDEX_MAX_BOOKS + 20 }, (_, i) =>
      status(`s${i}`, {
        skill: { source: 'github', ref: `acme/${i}`, description: 'd'.repeat(400) },
      }),
    )
    const text = formatSkillPromptSection(long)
    expect(text.length).toBeLessThanOrEqual(SKILL_INDEX_MAX_CHARS)
  })

  it('keeps core guides and user books ahead of other builtins', () => {
    const books = [
      ...['waw-tools', 'waw-workflow', 'waw-plugins'].map((id) =>
        status(id, {
          skill: { source: 'builtin', ref: 'waw-tui/builtin', description: `${id} guide` },
        }),
      ),
      ...Array.from({ length: 40 }, (_, i) =>
        status(`builtin-${String(i).padStart(2, '0')}`, {
          skill: { source: 'builtin', ref: 'waw-tui/builtin', description: 'builtin book' },
        }),
      ),
      status('my-own', {
        skill: { source: 'clawhub', ref: 'me/my-own', description: 'user book' },
      }),
    ]
    const text = formatSkillPromptSection(books)
    for (const id of ['waw-tools', 'waw-workflow', 'waw-plugins', 'my-own']) {
      expect(text, id).toContain(`id: ${id}`)
    }
    const lines = text.split('\n')
    const at = (id: string) => lines.findIndex((l) => l.includes(`id: ${id}`))
    // Core guides first in their fixed order, then the user's book, then builtins.
    expect(at('waw-tools')).toBeLessThan(at('waw-workflow'))
    expect(at('waw-workflow')).toBeLessThan(at('waw-plugins'))
    expect(at('waw-plugins')).toBeLessThan(at('my-own'))
    expect(at('my-own')).toBeLessThan(at('builtin-00'))
  })

  it('keeps a 33-book builtin set plus user books all visible', () => {
    const books = [
      ...Array.from({ length: 33 }, (_, i) =>
        status(i < 3 ? ['waw-tools', 'waw-workflow', 'waw-plugins'][i]! : `waw-skill-${i}`, {
          skill: {
            source: 'builtin',
            ref: 'waw-tui/builtin',
            description: '内置技能说明'.repeat(8),
          },
        }),
      ),
      ...Array.from({ length: 5 }, (_, i) => status(`user-${i}`)),
    ]
    const text = formatSkillPromptSection(books)
    for (const book of books) expect(text, book.id).toContain(`id: ${book.id}`)
    expect(text).not.toContain('未列出')
  })
})
