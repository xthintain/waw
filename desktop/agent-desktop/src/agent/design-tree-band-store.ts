/**
 * Design-tree band visibility, shared by the band and the mode dock.
 *
 * Collapsed is a per-conversation preference: the same conversation reopened
 * later should look the way it was left. "Focus the band" is a one-shot
 * request — the dock cannot render the band, so it asks, and the band answers
 * by expanding and revealing the first node waiting for confirmation.
 */
import { readBandCollapsed, writeBandCollapsed } from '../lib/design-tree-band'

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

let version = 0
const listeners = new Set<() => void>()
const collapsed = new Map<string, boolean>()
let focusRequest: { sessionId: string; token: number } | null = null
let focusToken = 0

function emit(): void {
  version += 1
  for (const listener of listeners) listener()
}

export function subscribeDesignTreeBand(onStoreChange: () => void): () => void {
  listeners.add(onStoreChange)
  return () => {
    listeners.delete(onStoreChange)
  }
}

export function getDesignTreeBandVersion(): number {
  return version
}

export function isDesignBandCollapsed(sessionId: string): boolean {
  const cached = collapsed.get(sessionId)
  if (cached !== undefined) return cached
  const stored = readBandCollapsed(storage(), sessionId)
  collapsed.set(sessionId, stored)
  return stored
}

export function setDesignBandCollapsed(sessionId: string, value: boolean): void {
  if (collapsed.get(sessionId) === value) return
  collapsed.set(sessionId, value)
  writeBandCollapsed(storage(), sessionId, value)
  emit()
}

/** Expand this conversation's band and ask it to show the next awaiting node. */
export function requestDesignTreeFocus(sessionId: string): void {
  focusToken += 1
  focusRequest = { sessionId, token: focusToken }
  collapsed.set(sessionId, false)
  writeBandCollapsed(storage(), sessionId, false)
  emit()
}

/** The band compares the token with the one it last served. */
export function designTreeBandFocus(): { sessionId: string; token: number } | null {
  return focusRequest
}

/** Tests and a host switch get a clean slate. */
export function resetDesignTreeBand(): void {
  collapsed.clear()
  focusRequest = null
  focusToken = 0
  emit()
}
