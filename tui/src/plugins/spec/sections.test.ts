import { describe, expect, it } from 'vitest'
import { findSection, sectionText, splitSections } from './sections.js'

const DOC = `# Plan: demo

Preamble line.

## Summary

Short summary.

## Technical Context

**Language**: TypeScript

### Nested stays inside

- item

## Constitution Check

GATE: pass.
`

describe('splitSections', () => {
  it('keeps the preamble and splits at level-2 headings only', () => {
    const sections = splitSections(DOC)
    expect(sections.map((s) => s.anchor)).toEqual([
      'intro',
      'summary',
      'technical-context',
      'constitution-check',
    ])
    // `### Nested` belongs to its parent section, not the index.
    expect(sections[2]?.title).toBe('Technical Context')
    expect(sectionText(DOC, sections[2]!)).toContain('### Nested stays inside')
  })

  it('never loses a line: the sections partition the document', () => {
    const lines = DOC.split('\n')
    const rebuilt = splitSections(DOC).flatMap((section) =>
      lines.slice(section.start - 1, section.end),
    )
    expect(rebuilt.join('\n')).toBe(DOC)
  })

  it('gives a Chinese heading a positional anchor', () => {
    const sections = splitSections('## 需求\n\n内容\n')
    expect(sections[0]?.anchor).toBe('sec-0')
  })

  it('strips the mandatory marker in either emphasis style', () => {
    const sections = splitSections(
      '## Requirements *(mandatory)*\na\n## Success _(mandatory)_\nb\n',
    )
    expect(sections.map((s) => s.anchor)).toEqual(['requirements', 'success'])
  })

  it('dedupes repeated headings', () => {
    const sections = splitSections('## Notes\na\n## Notes\nb\n')
    expect(sections.map((s) => s.anchor)).toEqual(['notes', 'notes-2'])
  })

  it('returns one section for a document without headings', () => {
    const sections = splitSections('just text\n')
    expect(sections).toHaveLength(1)
    expect(sections[0]?.anchor).toBe('intro')
  })

  it('returns nothing for an empty document', () => {
    expect(splitSections('')).toEqual([])
  })
})

describe('findSection', () => {
  const sections = splitSections(DOC)

  it('finds by anchor, with or without #', () => {
    expect(findSection(sections, 'summary')?.title).toBe('Summary')
    expect(findSection(sections, '#summary')?.title).toBe('Summary')
  })

  it('finds by title and by 1-based index', () => {
    expect(findSection(sections, 'Technical Context')?.anchor).toBe('technical-context')
    expect(findSection(sections, 3)?.anchor).toBe('technical-context')
  })

  it('returns null for an unknown key instead of guessing', () => {
    expect(findSection(sections, 'nope')).toBeNull()
    expect(findSection(sections, 99)).toBeNull()
  })
})
