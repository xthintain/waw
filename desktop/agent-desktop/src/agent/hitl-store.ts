import type { TuiPresentRequest } from './tui-types'

export type PendingHitl = {
  id: string
  prompt: string
  suggest?: string
  /**
   * A gallery request (`ui::present`). When present, the shell draws cards
   * instead of the text dialog and answers with the gallery's JSON.
   */
  present?: TuiPresentRequest
  /**
   * The conversation that asked.
   *
   * The store is process-wide (a host event is not tied to the visible chat),
   * so the answer has to name its conversation — otherwise the reply lands on
   * whichever session the host considers active and is silently dropped.
   */
  sessionId?: string
}

/**
 * Open questions, oldest first.
 *
 * ONE SLOT WAS WRONG: with two conversations running, the second conversation's
 * `hitl` event overwrote the first, and the first question lost its only entry
 * point (the host was still parked on it). A small queue keeps every ask
 * answerable; the dialog shows the oldest and the next one follows.
 */
let pending: PendingHitl[] = []
const listeners = new Set<() => void>()

function emit(): void {
  for (const l of listeners) l()
}

export function getPendingHitl(): PendingHitl | null {
  return pending[0] ?? null
}

export function setPendingHitl(next: PendingHitl): void {
  pending = [...pending.filter((item) => item.id !== next.id), next]
  emit()
}

export function clearPendingHitl(id?: string): void {
  const next = id ? pending.filter((item) => item.id !== id) : []
  if (next.length === pending.length) return
  pending = next
  emit()
}

export function subscribeHitl(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
