/**
 * Split a specification document into `##` sections.
 *
 * The point is progressive disclosure: a finished `plan.md` is several pages,
 * and a run that needs "the data model phase" must not pay for the whole file.
 * The index lists the sections; `spec::read` returns one of them.
 *
 * Only level-2 headings divide. `###` stays inside its parent on purpose — a
 * section is the unit the workflow names ("Phase 1", "User Story 2"), and
 * splitting finer would turn the index into a table of contents nobody reads.
 */

export interface DocSection {
  /** Stable within one file: `intro` for the preamble, otherwise a heading slug. */
  anchor: string
  title: string
  /** 1-based first line (the heading, or 1 for the preamble). */
  start: number
  /** 1-based inclusive last line. */
  end: number
  chars: number
}

const HEADING = /^##(?!#)\s+(.+?)\s*#*\s*$/
/** `Requirements *(mandatory)*` / `_(mandatory)_` → `Requirements`: the marker is not part of the name. */
const REQUIREMENT_MARK = /\s*[*_]\([^)]*\)[*_]\s*$/

function headingTitle(raw: string): string {
  return raw.replace(REQUIREMENT_MARK, '').trim()
}

function anchorFor(title: string, index: number): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  // A Chinese heading has no ASCII left; the positional fallback still opens it.
  return slug ? slug.slice(0, 48) : `sec-${index}`
}

export function splitSections(text: string): DocSection[] {
  const lines = text.split('\n')
  const headings: Array<{ line: number; title: string }> = []
  for (let i = 0; i < lines.length; i += 1) {
    const match = HEADING.exec(lines[i] ?? '')
    if (match?.[1]) headings.push({ line: i + 1, title: headingTitle(match[1]) })
  }

  const sections: DocSection[] = []
  const push = (anchor: string, title: string, start: number, end: number) => {
    if (end < start) return
    const body = lines.slice(start - 1, end).join('\n')
    sections.push({ anchor, title, start, end, chars: body.length })
  }

  const first = headings[0]
  if (!first) {
    if (text.trim()) push('intro', '(全文)', 1, lines.length)
    return sections
  }
  if (first.line > 1) push('intro', '(前言)', 1, first.line - 1)

  const used = new Map<string, number>()
  headings.forEach((heading, i) => {
    const next = headings[i + 1]
    const end = next ? next.line - 1 : lines.length
    const base =
      i === 0 && first.line === 1 ? anchorFor(heading.title, 0) : anchorFor(heading.title, i)
    const seen = used.get(base) ?? 0
    used.set(base, seen + 1)
    push(seen === 0 ? base : `${base}-${seen + 1}`, heading.title, heading.line, end)
  })
  return sections
}

/** The section a reader asked for: anchor (with or without `#`), title, or 1-based index. */
export function findSection(sections: DocSection[], key: string | number): DocSection | null {
  if (typeof key === 'number') return sections[key - 1] ?? null
  const wanted = key.trim().replace(/^#/, '')
  if (!wanted) return null
  const byAnchor = sections.find((section) => section.anchor === wanted)
  if (byAnchor) return byAnchor
  const byTitle = sections.find((section) => section.title === key.trim())
  if (byTitle) return byTitle
  if (/^\d+$/.test(wanted)) return sections[Number(wanted) - 1] ?? null
  return null
}

/** The text of one section, without re-splitting the rest of the document. */
export function sectionText(text: string, section: DocSection): string {
  return text
    .split('\n')
    .slice(section.start - 1, section.end)
    .join('\n')
}
