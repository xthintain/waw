import { useCallback, useSyncExternalStore } from 'react'
import { useStickToBottom } from '../lib/use-stick-to-bottom'
import { getStreamSnapshot, subscribeStream, type StreamSnapshot } from '../agent/stream-store'
import { UiSlot } from '../plugin/UiSlot'
import { sessionOwnsRun, useDesktop } from '../store'
import { AttachmentChips } from './AttachmentChips'
import { ContextCard } from './ContextCard'
import { GoalStatusBar } from './GoalStatusBar'
import { PlanPanel } from './PlanPanel'
import { ResponseCard } from './ResponseCard'

const EMPTY_STREAM: StreamSnapshot = { text: '', thinking: [] }

export function Transcript() {
  const { state, session, project, regenerate, loadOlder, loadingOlder } = useDesktop()
  // Only the conversation that owns the host run is streaming.
  const running = sessionOwnsRun(state, session.id)
  const canRegenerate = !state.running && session.messages.some((m) => m.role === 'user')
  const history = state.historyBySession[session.id]
  const lastId = session.messages[session.messages.length - 1]?.id
  const last = session.messages[session.messages.length - 1]
  // Streaming deltas live outside the reducer; the one card drawing them reads
  // the buffer here and merges it into the turn it belongs to.
  const subscribe = useCallback((cb: () => void) => subscribeStream(session.id, cb), [session.id])
  const live = useSyncExternalStore(
    subscribe,
    () => getStreamSnapshot(session.id),
    () => EMPTY_STREAM,
  )
  const liveActive = running && (live.text.length > 0 || live.thinking.length > 0)
  const streamKey = `${session.messages.length}:${last?.text?.length ?? 0}:${
    running ? 1 : 0
  }:${live.text.length}:${live.thinking.length}`
  const { listRef, onScroll, showJump, jumpToBottom } = useStickToBottom([streamKey], session.id)
  const streamedLast =
    running && last?.role === 'assistant' && (liveActive || last.text || last.thinking?.length)
      ? {
          ...last,
          text: last.text + live.text,
          thinking: [...(last.thinking ?? []), ...live.thinking],
        }
      : last

  return (
    <UiSlot id="chat.thread">
      <div className="thread">
        <UiSlot id="chat.thread-head">
          <div className="thread-head">
            <div className="who">
              <strong>{session.title}</strong>
              <span>{project?.name}</span>
            </div>
            <UiSlot id="chat.context">
              <ContextCard />
            </UiSlot>
          </div>
        </UiSlot>
        <UiSlot id="chat.goal">
          <GoalStatusBar />
        </UiSlot>
        <UiSlot id="chat.plan">
          <PlanPanel />
        </UiSlot>
        <div className="log-wrap">
          <UiSlot id="chat.log">
            <div className="log" ref={listRef} onScroll={onScroll}>
              {history?.hasMore ? (
                <div className="history-more">
                  <button
                    type="button"
                    className="history-more-btn"
                    onClick={loadOlder}
                    disabled={loadingOlder}
                  >
                    {loadingOlder ? '载入中…' : '载入更早'}
                  </button>
                </div>
              ) : null}
              {session.messages.map((message, index) =>
                message.role === 'user' ? (
                  <UiSlot key={message.id} id="transcript.user">
                    <div className="user-turn">
                      {message.attachments?.length ? (
                        <AttachmentChips items={message.attachments} />
                      ) : null}
                      <p className="user">{message.text}</p>
                    </div>
                  </UiSlot>
                ) : (
                  <UiSlot key={message.id} id="transcript.response">
                    <ResponseCard
                      message={
                        index === session.messages.length - 1 ? (streamedLast ?? message) : message
                      }
                      streaming={running && message.id === lastId}
                    />
                  </UiSlot>
                ),
              )}
              {canRegenerate ? (
                <div className="regenerate-row">
                  <button
                    type="button"
                    className="regenerate"
                    onClick={regenerate}
                    title="重新运行上一轮提问"
                  >
                    <span aria-hidden>↻</span>
                    重新生成这一轮
                  </button>
                </div>
              ) : null}
            </div>
          </UiSlot>
          {showJump ? (
            <UiSlot id="chat.jump">
              <button
                type="button"
                className="log-jump"
                onClick={jumpToBottom}
                title="跳到最新"
                aria-label="跳到聊天底部"
              >
                <span aria-hidden>↓</span>
                最新
              </button>
            </UiSlot>
          ) : null}
        </div>
      </div>
    </UiSlot>
  )
}
