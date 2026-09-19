// 跨会话后台续跑：切走会话时缓存消息，流事件按 requestId 路由到对应会话缓存。
import type { ChatUiMessage } from './chat-ui-message'
import { ensureBlocks, finalizeTurnBlocks, textFromBlocks } from './assistant-blocks'

export interface SessionLiveSnapshot {
  messages: ChatUiMessage[]
  requestId: string | null
  busy: boolean
}

const requestToSession = new Map<string, string>()
const sessionCache = new Map<string, SessionLiveSnapshot>()

export function bindRequestToSession(requestId: string, sessionId: string): void {
  if (!requestId || !sessionId || sessionId === 'new') return
  requestToSession.set(requestId, sessionId)
}

export function sessionIdForRequest(requestId: string): string | undefined {
  return requestToSession.get(requestId)
}

export function clearLiveRequest(requestId: string): void {
  const sid = requestToSession.get(requestId)
  requestToSession.delete(requestId)
  if (!sid) return
  const snap = sessionCache.get(sid)
  if (snap && snap.requestId === requestId) {
    sessionCache.set(sid, {
      messages: snap.messages.map((m) => {
        if (!m.streaming) return m
        const blocks = finalizeTurnBlocks(ensureBlocks(m.blocks, m.text))
        return { ...m, blocks, text: textFromBlocks(blocks), streaming: false }
      }),
      requestId: null,
      busy: false,
    })
  }
}

/** 丢弃会话画布缓存（sync 已权威落地，或切回时决定从服务端重载） */
export function dropSessionSnapshot(sessionId: string | null | undefined): void {
  if (!sessionId || sessionId === 'new') return
  sessionCache.delete(sessionId)
}

/** 切走前：把当前画布消息存进该会话缓存 */
export function stashSessionSnapshot(
  sessionId: string | null | undefined,
  messages: ChatUiMessage[],
  opts: { requestId: string | null; busy: boolean },
): void {
  if (!sessionId || sessionId === 'new') return
  sessionCache.set(sessionId, {
    messages: messages.map((m) => ({ ...m, blocks: m.blocks ? [...m.blocks] : undefined })),
    requestId: opts.requestId,
    busy: opts.busy,
  })
  if (opts.requestId) bindRequestToSession(opts.requestId, sessionId)
}

/** 切回时：若有缓存（含进行中流）则取出 */
export function takeSessionSnapshot(
  sessionId: string | null | undefined,
): SessionLiveSnapshot | null {
  if (!sessionId || sessionId === 'new') return null
  return sessionCache.get(sessionId) ?? null
}

export function peekSessionSnapshot(
  sessionId: string | null | undefined,
): SessionLiveSnapshot | null {
  if (!sessionId || sessionId === 'new') return null
  return sessionCache.get(sessionId) ?? null
}

/** 后台会话的消息函数式更新 */
export function updateCachedMessages(
  sessionId: string,
  updater: (prev: ChatUiMessage[]) => ChatUiMessage[],
): void {
  const prev = sessionCache.get(sessionId)
  if (!prev) {
    // 无 stash 时仅在仍有 request 绑定时补建，避免凭空 busy 快照污染切回判断
    let requestId: string | null = null
    for (const [rid, sid] of requestToSession) {
      if (sid === sessionId) {
        requestId = rid
        break
      }
    }
    if (!requestId) return
    sessionCache.set(sessionId, {
      messages: updater([]),
      requestId,
      busy: true,
    })
    return
  }
  const messages = updater(prev.messages)
  sessionCache.set(sessionId, {
    messages,
    requestId: prev.requestId,
    busy: prev.busy,
  })
}

/**
 * 流事件应作用的会话：优先 request→session 映射，否则视为当前可见会话。
 * 返回 null 表示应更新可见画布；返回 string 表示只更新该会话缓存。
 */
export function routeStreamTarget(
  requestId: string,
  visibleSessionId: string | null,
): { mode: 'visible' } | { mode: 'cache'; sessionId: string } {
  const bound = requestToSession.get(requestId)
  if (!bound) return { mode: 'visible' }
  if (!visibleSessionId || visibleSessionId === 'new' || bound === visibleSessionId) {
    return { mode: 'visible' }
  }
  return { mode: 'cache', sessionId: bound }
}

/** 测试/热更新用 */
export function resetLiveRunRegistry(): void {
  requestToSession.clear()
  sessionCache.clear()
}
