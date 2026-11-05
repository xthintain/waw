/**
 * Whether an incoming snapshot predates what a cache already holds.
 *
 * The host sends persisted plans/goals when a client connects, and a
 * reconnecting client also re-asks for missed events. The two can arrive in
 * either order, so a merge that trusted arrival order alone could put an older
 * plan back on screen. Both shapes carry `updatedAt`; missing or unparseable
 * stamps only skip the guard (incoming wins), never block a legitimate update.
 */
export function isOlderUpdate(next: string | undefined, prev: string | undefined): boolean {
  if (!next || !prev) return false
  const nextAt = Date.parse(next)
  const prevAt = Date.parse(prev)
  return Number.isFinite(nextAt) && Number.isFinite(prevAt) && nextAt < prevAt
}
