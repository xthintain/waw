/**
 * The `/resume` picker's pure arithmetic: ordering, visibility, the cursor.
 *
 * Both the reducer (which moves the cursor and reads the picked row) and the
 * renderer (which draws it) call THESE functions. That is deliberate: the one
 * bug this shape prevents is a cursor that points at a row the screen is not
 * showing — the arrow key and the drawn highlight resolving the same index
 * against different lists. `showAll` is the only thing that changes the visible
 * set, so it is applied in exactly one place.
 */
import type { SessionPickerState, SessionRow } from './model.js'
import type { SessionScope } from '../local/session-scope.js'

/** The order the groups are drawn in: the directory you are in, then the rest. */
const SCOPE_RANK: Record<SessionScope, number> = { current: 0, unknown: 1, other: 2 }

/** Group headings. `unknown` is its own group, never folded into `current`. */
export const SESSION_GROUP_LABEL: Record<SessionScope, string> = {
  current: 'this directory',
  unknown: 'unknown directory',
  other: 'other directories',
}

/**
 * Newest first inside a scope, scopes in a fixed order.
 *
 * Ordering happens ONCE, when the rows arrive, so the cursor indexes a stable
 * array for the life of the picker. `updatedAt` rather than `createdAt`: a
 * conversation you touched yesterday is the one you are looking for, even if it
 * was started last month.
 */
export function orderSessions(rows: SessionRow[]): SessionRow[] {
  return [...rows].sort(
    (a, b) => SCOPE_RANK[a.scope] - SCOPE_RANK[b.scope] || b.updatedAt - a.updatedAt,
  )
}

/**
 * The rows the screen actually shows.
 *
 * `other` is hidden until the `a` toggle: isolation is the default, and the
 * escape hatch is explicit rather than a scroll away. `unknown` is always
 * shown — a session whose header lost its root is not evidence that it belongs
 * to another project, and hiding it would be data loss.
 */
export function visibleSessions(p: SessionPickerState): SessionRow[] {
  return p.showAll ? p.rows : p.rows.filter((r) => r.scope !== 'other')
}

/** Keep a cursor inside a list that may have shrunk (a toggle, a failed load). */
export function clampSessionCursor(p: SessionPickerState): number {
  return Math.min(Math.max(p.cursor, 0), Math.max(visibleSessions(p).length - 1, 0))
}

/** The row Enter would open. */
export function pickedSession(p: SessionPickerState): SessionRow | undefined {
  return visibleSessions(p)[p.cursor]
}

/** The group a row starts, for drawing a heading above it (null: same as above). */
export function groupBreak(visible: SessionRow[], index: number): SessionScope | null {
  const row = visible[index]
  if (!row) return null
  return index === 0 || visible[index - 1]!.scope !== row.scope ? row.scope : null
}
