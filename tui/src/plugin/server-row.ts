/**
 * The hub's status, in the shape the UI renders.
 *
 * Takes a STRUCTURAL view rather than importing the hub's `ServerStatus`: the
 * feed is the UI's side of the seam and the hub is the plugin ecosystem's own
 * module, so naming its type here would be the coupling the whole plugin design
 * exists to avoid. The hub's real status satisfies this shape without knowing
 * about it.
 *
 * One implementation, called from both the feed (which draws the registry) and
 * the bundled-plugin runner (which lets a mechanism read the catalogue) — two
 * copies would be two answers to "what does a server row look like".
 */
import type { ServerRow } from './model.js'

export function toServerRow(s: {
  id: string
  name: string
  transport: string
  state: ServerRow['state']
  toolCount: number
  pids: number[]
  enabled: boolean
  origin: string
  error?: string
  skill?: {
    source: 'github' | 'clawhub' | 'builtin'
    ref: string
    description?: string
    files?: string[]
  }
}): ServerRow {
  // The copy is defensive: a later mutation of the hub's state must not
  // retroactively change a row the caller is already drawing.
  return {
    id: s.id,
    name: s.name,
    transport: s.transport,
    state: s.state,
    toolCount: s.toolCount,
    pids: [...s.pids],
    enabled: s.enabled,
    origin: s.origin,
    ...(s.error ? { error: s.error } : {}),
    ...(s.skill
      ? {
          kind: 'skill' as const,
          ...(s.skill.description ? { description: s.skill.description } : {}),
          source: s.skill.source,
          ref: s.skill.ref,
          ...(s.skill.files ? { files: s.skill.files.length } : {}),
        }
      : {}),
  }
}
