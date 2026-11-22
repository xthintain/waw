/**
 * Node-tree search: what a query matches and which slice of a message to mark.
 *
 * The list never grows shorter on a search — nodes that do not match dim, so
 * the graph keeps its shape and the reader keeps their place. Matching is
 * deliberately loose (substring, then in-order characters) because node
 * messages are prose, while `#seq` and the branch name are exact handles.
 */

export type SearchableNode = {
  id: string
  branch: string
  seq: number
  message: string
}

export type HighlightPart = { text: string; hit: boolean }

export function foldText(value: string): string {
  return value.toLowerCase().replace(/\s+/g, '')
}

/** Substring first; otherwise the characters must appear in order. */
export function fuzzyMatch(haystack: string, query: string): boolean {
  const q = foldText(query)
  if (!q) return true
  const h = foldText(haystack)
  if (h.includes(q)) return true
  let cursor = 0
  for (const ch of h) {
    if (ch !== q[cursor]) continue
    cursor += 1
    if (cursor === q.length) return true
  }
  return false
}

export function nodeSearchText(node: SearchableNode): string {
  return `${node.message} ${node.branch} #${node.seq} ${node.id}`
}

/** Ids that match the query. An empty query matches everything. */
export function matchNodeIds(nodes: SearchableNode[], query: string): Set<string> {
  const trimmed = query.trim()
  if (!trimmed) return new Set(nodes.map((node) => node.id))
  return new Set(nodes.filter((node) => fuzzyMatch(nodeSearchText(node), trimmed)).map((n) => n.id))
}

/**
 * Split a label into plain and highlighted runs for the literal query.
 *
 * Only a literal hit is marked: a fuzzy match can land on characters far
 * apart, and wrapping them individually would read as noise. The row still
 * stays bright, so the user sees that it matched.
 */
export function highlightParts(text: string, query: string): HighlightPart[] {
  const q = query.trim()
  if (!q) return [{ text, hit: false }]
  const index = text.toLowerCase().indexOf(q.toLowerCase())
  if (index < 0) return [{ text, hit: false }]
  const parts: HighlightPart[] = []
  if (index > 0) parts.push({ text: text.slice(0, index), hit: false })
  parts.push({ text: text.slice(index, index + q.length), hit: true })
  if (index + q.length < text.length) {
    parts.push({ text: text.slice(index + q.length), hit: false })
  }
  return parts
}
