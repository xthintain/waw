/** 会话输入历史（含 slash），仿 TUI 上下键翻阅。 */
export const INPUT_HISTORY_MAX = 80

export function inputHistoryStorageKey(sessionId: string | null | undefined): string {
  const sid = sessionId?.trim() && sessionId !== 'new' ? sessionId : 'new'
  return `waw.inputHistory.${sid}`
}

export function pushInputHistory(list: string[], entry: string): string[] {
  const t = entry.replace(/\s+$/, '')
  if (!t) return list
  if (list[list.length - 1] === t) return list
  const next = [...list, t]
  return next.length > INPUT_HISTORY_MAX ? next.slice(-INPUT_HISTORY_MAX) : next
}

export function loadInputHistory(sessionId: string | null | undefined): string[] {
  if (typeof localStorage === 'undefined') return []
  try {
    const raw = localStorage.getItem(inputHistoryStorageKey(sessionId))
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((x): x is string => typeof x === 'string' && x.length > 0)
      .slice(-INPUT_HISTORY_MAX)
  } catch {
    return []
  }
}

export function saveInputHistory(sessionId: string | null | undefined, list: string[]): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(
      inputHistoryStorageKey(sessionId),
      JSON.stringify(list.slice(-INPUT_HISTORY_MAX)),
    )
  } catch {
    // quota / private mode
  }
}

export function isCursorOnFirstLine(value: string, cursor: number): boolean {
  return !value.slice(0, Math.max(0, cursor)).includes('\n')
}

export function isCursorOnLastLine(value: string, cursor: number): boolean {
  return !value.slice(Math.max(0, cursor)).includes('\n')
}
