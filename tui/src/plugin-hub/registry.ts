/**
 * The external-tool catalogue — the plugin ecosystem's own registry.
 *
 * Separate from the built-in `ToolRegistry` on purpose. Built-ins are always
 * callable and never change; an external tool must be found and then explicitly
 * loaded before the model may call it. Two catalogues keep that boundary
 * enforceable: everything here is external by construction, so no call site has
 * to ask whether it is.
 *
 * Search is a BRIEF index — a name and one short line. The full schema is what
 * `load` exists to spend context on deliberately, so returning it from search
 * would defeat the split.
 */
import type { ExternTool, ToolBrief } from './types.js'

/** How many hits a search returns when the caller does not say. */
export const DEFAULT_SEARCH_LIMIT = 20

/** Hard ceiling, so one call can never flood the context. */
export const MAX_SEARCH_LIMIT = 50

/** Longest brief line. One hit must stay one readable row. */
const BRIEF_CHARS = 60

export class ExternRegistry {
  private readonly tools = new Map<string, ExternTool>()
  private readonly uses = new Map<string, number>()

  /**
   * Add one tool. A duplicate name is an ERROR, not a silent replace: two
   * servers offering the same tool would make "which one ran?" unanswerable, and
   * the later registration would quietly shadow the earlier.
   */
  register(tool: ExternTool): void {
    if (this.tools.has(tool.name)) {
      throw new Error(`external tool already registered: ${tool.name}`)
    }
    this.tools.set(tool.name, tool)
  }

  get(name: string): ExternTool | undefined {
    return this.tools.get(name)
  }

  /**
   * Drop one tool by name. Returns whether it was there.
   *
   * Needed for a SINGLE tool going away while its server stays: a plugin that
   * withdraws one of its in-process tools is not removing the server. The
   * server-wide `unregisterServer` is a different act and both are kept.
   */
  unregister(name: string): boolean {
    this.uses.delete(name)
    return this.tools.delete(name)
  }

  list(): ExternTool[] {
    return [...this.tools.values()]
  }

  /** Drop every tool of one server; returns the names removed. */
  unregisterServer(serverId: string): string[] {
    const removed: string[] = []
    for (const [name, t] of this.tools) {
      if (t.serverId === serverId) {
        this.tools.delete(name)
        removed.push(name)
      }
    }
    return removed
  }

  /** How many times this tool has been called (0 for an unknown name). */
  useCount(name: string): number {
    return this.uses.get(name) ?? 0
  }

  /** Count a call. Unknown names are ignored — a use is not a registration. */
  recordUse(name: string): void {
    if (!this.tools.has(name)) return
    this.uses.set(name, this.useCount(name) + 1)
  }

  /**
   * Brief hits for `q` (name or description, case-insensitive). An empty query
   * lists everything, ordered by use so the tools the model actually reaches for
   * rise to the top as a session runs.
   */
  search(q: string, limit = DEFAULT_SEARCH_LIMIT): ToolBrief[] {
    const needle = q.trim().toLowerCase()
    const all = this.list().filter((t) => {
      if (!needle) return true
      return (
        t.name.toLowerCase().includes(needle) ||
        (t.description ?? '').toLowerCase().includes(needle)
      )
    })
    all.sort((a, b) => {
      const d = this.useCount(b.name) - this.useCount(a.name)
      return d !== 0 ? d : a.name.localeCompare(b.name)
    })
    // A non-positive / NaN limit is a caller mistake, not "give me nothing".
    const n =
      Number.isFinite(limit) && limit > 0 ? Math.min(limit, MAX_SEARCH_LIMIT) : DEFAULT_SEARCH_LIMIT
    return all.slice(0, n).map((t) => ({
      name: t.name,
      brief: briefOf(t),
      serverId: t.serverId,
      serverName: t.serverName,
    }))
  }
}

/** One-line, bounded description. Never the schema. */
function briefOf(t: ExternTool): string {
  const one = (t.description ?? '').replace(/\s+/g, ' ').trim()
  if (!one) return '(no description)'
  return one.length > BRIEF_CHARS ? `${one.slice(0, BRIEF_CHARS - 1)}…` : one
}
