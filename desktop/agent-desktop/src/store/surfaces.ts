/**
 * Which stage panes a conversation can fill, and which one it should show.
 *
 * Pure rules live here rather than in the reducer so they can be tested
 * without building a whole store, and so the answer to "why is this tab
 * disabled?" has exactly one definition.
 */
import type { ChatMessage, Session, Surface, ToolCard } from '../types'

/** Higher wins when a pane becomes ready while another is on screen. */
const RANK: Record<Surface, number> = { diff: 2, console: 1, tasks: 0, overview: -1 }

/** A tool card belongs to the code-changes pane only if it carries a patch. */
export function surfaceOfTool(card: Pick<ToolCard, 'diff'>): Surface {
  return card.diff ? 'diff' : 'console'
}

/** Every pane a message list can fill. */
export function surfacesFromMessages(messages: ChatMessage[]): Surface[] {
  const ready = new Set<Surface>()
  for (const message of messages) {
    for (const tool of message.tools) ready.add(surfaceOfTool(tool))
  }
  return [...ready]
}

/** The pane a conversation should show when the user has not chosen one. */
export function preferredSurface(ready: Surface[]): Surface | null {
  let best: Surface | null = null
  for (const surface of ready) {
    if (!best || RANK[surface] > RANK[best]) best = surface
  }
  return best
}

type SurfaceState = Pick<Session, 'readySurfaces' | 'activeSurface' | 'surfacePinned'>

/**
 * Fold one newly arrived tool into a session's panes.
 *
 * Taking over the stage is the thing to be careful about: an apply-patch call
 * is worth a jump (nothing was visible before it), a console entry is not
 * (the user asked for the diff, or is reading the console). After the user
 * picks a tab by hand, nothing takes the stage from them again.
 */
export function noteSurface(
  session: SurfaceState,
  surface: Surface,
): Pick<Session, 'readySurfaces' | 'activeSurface'> {
  const known = session.readySurfaces.includes(surface)
  const readySurfaces = known ? session.readySurfaces : [...session.readySurfaces, surface]
  if (session.activeSurface === null) return { readySurfaces, activeSurface: surface }
  if (session.surfacePinned || known) return { readySurfaces, activeSurface: session.activeSurface }
  return {
    readySurfaces,
    activeSurface: RANK[surface] > RANK[session.activeSurface] ? surface : session.activeSurface,
  }
}

/**
 * Panes implied by a transcript that replaced the current one (open a saved
 * conversation, resume, replay a history page).
 */
export function withHistorySurfaces(
  session: SurfaceState,
  messages: ChatMessage[],
): Pick<Session, 'readySurfaces' | 'activeSurface'> {
  const readySurfaces = [...new Set([...session.readySurfaces, ...surfacesFromMessages(messages)])]
  return {
    readySurfaces,
    activeSurface: session.activeSurface ?? preferredSurface(readySurfaces),
  }
}

/** Older blocks added above the transcript cannot change what is on screen. */
export function withPrependedSurfaces(
  session: SurfaceState,
  messages: ChatMessage[],
): Pick<Session, 'readySurfaces'> {
  return {
    readySurfaces: [...new Set([...session.readySurfaces, ...surfacesFromMessages(messages)])],
  }
}
