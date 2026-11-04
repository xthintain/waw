/**
 * SKILL.md frontmatter: just `name` and `description`.
 *
 * Kept text-only so a book that arrives in memory (a ZIP entry) never needs a
 * temporary file on disk just to learn its own name.
 */

export interface SkillMeta {
  name?: string
  description?: string
}

/**
 * Parse the `---` block at the top of SKILL.md. Supports YAML folded/literal
 * blocks (`description: >` / `|`) so a multi-line description is not reported as
 * the literal character. Returns null when there is no frontmatter.
 */
export function parseSkillFrontmatterText(text: string): SkillMeta | null {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  if (!m?.[1]) return null
  const lines = m[1].split(/\r?\n/)
  const values: Record<string, string> = {}
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (/^\s/.test(line)) continue // continuation of the previous block
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    const key = line.slice(0, idx).trim()
    let val = line.slice(idx + 1).trim()
    if (/^[>|][+-]?$/.test(val)) {
      const block: string[] = []
      while (i + 1 < lines.length && (lines[i + 1]!.trim() === '' || /^\s/.test(lines[i + 1]!))) {
        block.push(lines[++i]!.trim())
      }
      val = block.join(val.startsWith('|') ? '\n' : ' ').trim()
    }
    const quoted = /^["'](.*)["']$/.exec(val)
    if (quoted) val = quoted[1]!
    if (val) values[key] = val
  }
  const meta: SkillMeta = {}
  if (values.name) meta.name = values.name
  if (values.description) meta.description = values.description
  return meta
}
