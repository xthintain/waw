const STORAGE_KEY = 'waw:desktop:last-browse-dir'

export function getLastBrowseDir(): string {
  try {
    return localStorage.getItem(STORAGE_KEY)?.trim() ?? ''
  } catch {
    return ''
  }
}

export function setLastBrowseDir(path: string): void {
  const trimmed = path.trim()
  if (!trimmed) return
  try {
    localStorage.setItem(STORAGE_KEY, trimmed)
  } catch {
    /* ignore quota */
  }
}
