/** 裁到最后一条 user（含），丢掉其后的 assistant / tool 半截或整轮回复。 */
export function trimToLastUserTurn<T extends { role: string }>(messages: T[]): T[] | null {
  let lastUser = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === 'user') {
      lastUser = i
      break
    }
  }
  if (lastUser < 0) return null
  return messages.slice(0, lastUser + 1)
}
