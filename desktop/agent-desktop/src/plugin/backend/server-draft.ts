/**
 * The registry's one-line "add a server" grammar.
 *
 * `a` asks for a declaration on ONE line, because the alternative — a field-by-
 * field form — is several new surfaces (tab order, validation display, its own
 * overlay) for a string the user usually pastes from a README. The shape is the
 * one those READMEs are already written in:
 *
 *   id command [args…]        e.g.  weather npx -y @acme/weather-mcp
 *   id https://host/mcp       an HTTP endpoint, detected from the URL
 *
 * The result is a DRAFT in the host's own terms, not the hub's `PluginServer`:
 * `plugin/model.ts` is the host's view of plugins and the hub is the ecosystem's
 * own module, so the feed — which owns both sides — does the translating. Same
 * one-way dependency the rest of the plugin design runs on.
 */

/** A server the user asked for, before the feed turns it into a declaration. */
export interface ServerDraft {
  id: string
  name: string
  transport: 'stdio' | 'http' | 'sse'
  command?: string
  args?: string[]
  url?: string
}

export type DraftResult = { ok: true; draft: ServerDraft } | { ok: false; error: string }

/**
 * Parse one line into a draft, or explain what is missing.
 *
 * The errors are the user's to read, so they name the shape rather than the
 * grammar: a bare `want` is useless next to a prompt that already shows it.
 */
export function parseServerDraft(line: string): DraftResult {
  const parts = line.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return { ok: false, error: 'add: id command [args…]' }
  const [id, target, ...args] = parts
  if (!target) return { ok: false, error: `"${id}" needs a command or a URL` }

  // A URL is its own transport; anything else is a program to spawn.
  if (/^https?:\/\//i.test(target)) {
    return { ok: true, draft: { id: id!, name: id!, transport: 'http', url: target } }
  }
  return {
    ok: true,
    draft: { id: id!, name: id!, transport: 'stdio', command: target, args },
  }
}
