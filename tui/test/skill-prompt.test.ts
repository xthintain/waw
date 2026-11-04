/**
 * The `## Installed skills` prompt section.
 *
 * It is an INDEX, not the books: disabled books are parked and must not appear,
 * and the section has to stay small however many books are installed.
 */
import { describe, expect, it } from 'vitest'
import { formatSkillPromptSection } from '../src/plugin-hub/skill-book/read.js'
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
    const many = Array.from({ length: 30 }, (_, i) => status(`s${String(i).padStart(2, '0')}`))
    const text = formatSkillPromptSection(many)
    const bullets = text.split('\n').filter((l) => l.startsWith('- s'))
    expect(bullets).toHaveLength(25)
    expect(text).toContain('另有 5 个')
  })

  it('stays within 4000 characters even with long descriptions', () => {
    const long = Array.from({ length: 30 }, (_, i) =>
      status(`s${i}`, {
        skill: { source: 'github', ref: `acme/${i}`, description: 'd'.repeat(400) },
      }),
    )
    const text = formatSkillPromptSection(long)
    expect(text.length).toBeLessThanOrEqual(4_000)
  })
})
