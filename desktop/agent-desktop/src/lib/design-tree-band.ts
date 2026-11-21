/**
 * Design-tree band: the parts that are not React.
 *
 * The band sits above the composer, so "collapsed" is remembered per
 * conversation, and cards are laid out left to right — depth is no longer
 * carried by indentation, so the connector between neighbours says whether the
 * next card is deeper, a sibling, or a step back up.
 *
 * Kept free of DOM and storage globals so node tests can exercise it.
 */

export const BAND_KEY_PREFIX = 'waw.designTreeBand.'

export function bandStorageKey(sessionId: string): string {
  return `${BAND_KEY_PREFIX}${sessionId}`
}

/** Enough of `Storage` for a preference: a browser, a test stub, or nothing. */
type ReadableStorage = Pick<Storage, 'getItem'>
type WritableStorage = Pick<Storage, 'setItem'>

/** Absent or unreadable storage reads as expanded: never hide work by default. */
export function readBandCollapsed(storage: ReadableStorage | null, sessionId: string): boolean {
  if (!storage) return false
  try {
    return storage.getItem(bandStorageKey(sessionId)) === '0'
  } catch {
    return false
  }
}

export function writeBandCollapsed(
  storage: WritableStorage | null,
  sessionId: string,
  collapsed: boolean,
): void {
  if (!storage) return
  try {
    storage.setItem(bandStorageKey(sessionId), collapsed ? '0' : '1')
  } catch {
    // A blocked storage must not break the band; the choice just will not stick.
  }
}

export type BandConnector = '→' | '↳' | '↰'

/**
 * The mark between two depth-first neighbours: `↳` into a child, `↰` back up
 * to an ancestor, `→` to a sibling. The first card has none.
 */
export function bandConnector(previousDepth: number | null, depth: number): BandConnector | null {
  if (previousDepth === null) return null
  if (depth > previousDepth) return '↳'
  if (depth < previousDepth) return '↰'
  return '→'
}
