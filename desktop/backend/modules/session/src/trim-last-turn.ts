import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('trim-last-turn', 'run', 'basic')

/** 裁到最后一条 user（含），丢掉其后的 assistant / tool 半截或整轮回复。 */
export function trimToLastUserTurn<T extends { role: string }>(messages: T[]): T[] | null {
  let lastUser = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === 'user') {
      lastUser = i
      break
    }
  }
  if (lastUser < 0) {
    log.debug({ total: messages.length }, 'trim.no-user-turn')
    return null
  }
  const trimmed = messages.slice(0, lastUser + 1)
  log.debug(
    { total: messages.length, kept: trimmed.length, dropped: messages.length - trimmed.length },
    'trim.done',
  )
  return trimmed
}
