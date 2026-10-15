export type PendingHitl = {
  id: string
  prompt: string
  suggest?: string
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
