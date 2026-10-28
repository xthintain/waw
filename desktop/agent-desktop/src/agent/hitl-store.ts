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
}

let pending: PendingHitl | null = null
const listeners = new Set<() => void>()

function emit(): void {
  for (const l of listeners) l()
}

export function getPendingHitl(): PendingHitl | null {
  return pending
}

export function setPendingHitl(next: PendingHitl): void {
  pending = next
  emit()
}

export function clearPendingHitl(id?: string): void {
  if (!pending) return
  if (id && pending.id !== id) return
  pending = null
  emit()
}

export function subscribeHitl(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
