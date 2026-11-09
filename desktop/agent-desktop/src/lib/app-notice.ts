/**
 * Small, dismissible notices for conditions that are not tied to one panel.
 *
 * The first use is storage: the model catalog and API keys live in webview
 * `localStorage`, and a quota/private-mode failure used to be swallowed while
 * the UI kept showing the new value — settings that quietly vanish on restart.
 */
export interface AppNotice {
  id: string
  text: string
}

let notices: AppNotice[] = []
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

export function getNotices(): AppNotice[] {
  return notices
}

export function subscribeNotices(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Idempotent by id: a write loop must not stack the same warning. */
export function pushNotice(id: string, text: string): void {
  if (notices.some((notice) => notice.id === id)) return
  notices = [...notices, { id, text }]
  emit()
}

export function dismissNotice(id: string): void {
  const next = notices.filter((notice) => notice.id !== id)
  if (next.length === notices.length) return
  notices = next
  emit()
}
