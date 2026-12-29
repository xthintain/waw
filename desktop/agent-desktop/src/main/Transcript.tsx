import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type UIEvent,
} from 'react'
import { useStickToBottom } from '../lib/use-stick-to-bottom'
import { parseTaskNotice } from '../lib/task-notice'
import { appendText } from '../lib/message-segments'
import {
  getHolographicUi,
  getHolographicUiVersion,
  subscribeHolographicUi,
  togglePopover,
} from '../agent/holographic-ui-store'
import { getStreamSnapshot, subscribeStream, type StreamSnapshot } from '../agent/stream-store'
import { TasksMicroCounter } from '../overlays/tasks/TasksPopover'
import { UiSlot } from '../plugin/UiSlot'
import { sessionOwnsRun, useDesktop } from '../store'
import { AttachmentChips } from './AttachmentChips'
import { BrandMark } from './BrandMark'
import { ContextCard } from './ContextCard'
import { ParallelCards } from './ParallelCard'
import { SlashTurn } from './SlashTurn'
import { UserMessage } from './UserMessage'
import { GoalStatusBar } from './GoalStatusBar'
import { splitSlashEcho } from '../slash/echo'
import { formatFullTimestamp, formatRunDuration, formatTurnEndedAt } from '../lib/run-clock-format'
import { QuickReplies } from './QuickReplies'
import { ResponseCard } from './ResponseCard'
import { TaskNoticeCard } from './TaskNoticeCard'

const EMPTY_STREAM: StreamSnapshot = { text: '', thinking: [] }
/** `scrollTop` at or below this counts as the top (trackpads report negatives). */
const LOAD_OLDER_TOP_PX = 4
/** Ask for the next warm-up this far from the loaded start, before the top. */
const PREWARM_TRIGGER_PX = 400
/** Same band the stick-to-bottom hook treats as the live end. */
const NEAR_BOTTOM_PX = 72

export function Transcript() {
  const { state, session, project, regenerate, editAndResend, prefetchOlder, loadingOlder } =
    useDesktop()
  useSyncExternalStore(subscribeHolographicUi, getHolographicUiVersion, getHolographicUiVersion)
  const workspaceOpen = getHolographicUi().activePopover === 'workspace'
  // Only the conversation that owns the host run is streaming.
  const running = sessionOwnsRun(state, session.id)
  const canRegenerate =
    !running && session.messages.some((m) => m.role === 'user' && !parseTaskNotice(m.text))
  const sessionLastMeta = state.lastRunMetaBySession?.[session.id]
  const sessionLastRun = state.lastRun?.sessionId === session.id ? state.lastRun : null
  const turnElapsedMs = sessionLastMeta?.elapsedMs ?? sessionLastRun?.elapsedMs ?? null
  const turnEndedAt = sessionLastMeta?.endedAt ?? session.updatedAt
  const turnEndedLabel = turnEndedAt > 0 ? formatTurnEndedAt(turnEndedAt) : ''
  const turnEndedTitle = turnEndedAt > 0 ? formatFullTimestamp(turnEndedAt) : undefined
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
  const lastUserMsgId = useMemo(() => {
    for (let i = session.messages.length - 1; i >= 0; i -= 1) {
      const m = session.messages[i]
      if (m?.role === 'user' && !parseTaskNotice(m.text)) return m.id
    }
    return null
  }, [session.messages])
  const prevUserAnchorRef = useRef<{ sessionId: string; userMsgId: string | null }>({
    sessionId: session.id,
    userMsgId: lastUserMsgId,
  })
  useLayoutEffect(() => {
    const prev = prevUserAnchorRef.current
    prevUserAnchorRef.current = { sessionId: session.id, userMsgId: lastUserMsgId }
    if (prev.sessionId !== session.id) return
    if (lastUserMsgId && lastUserMsgId !== prev.userMsgId) {
      jumpToBottom()
    }
  }, [session.id, lastUserMsgId, jumpToBottom])
  const firstId = session.messages[0]?.id
  /**
   * Older history is warmed, not fetched on demand.
   *
   * Waiting for the user to reach the very top stalls the scroll: the spinner
   * waits on disk, and once the page lands the viewport sits below the top with
   * no scroll event left to fire. The store keeps two or three pages ready, so
   * this only asks for a top-up once the view comes within `PREWARM_TRIGGER_PX`
   * of the loaded start — the next pages arrive while the user is still reading
   * the ones already rendered.
   *
   * `anchorRef` records the scroll height and first message id at trigger time.
   * It survives several prepends (a warm-up delivers pages back to back) and is
   * only released at the live end or when there is nothing older left.
   */
  const anchorRef = useRef<{ height: number; firstId: string | undefined } | null>(null)
  /** Session whose opening warm-up already ran; one per conversation. */
  const warmedRef = useRef<string | null>(null)
  const maybeLoadOlder = (el: HTMLDivElement) => {
    if (!history?.hasMore) return
    // A log that does not overflow has no top to scroll to; warming there would
    // cascade every page as soon as the transcript mounts.
    if (el.scrollHeight <= el.clientHeight + LOAD_OLDER_TOP_PX) return
    if (el.scrollTop > PREWARM_TRIGGER_PX) {
      // Back at the live end: let the stick-to-bottom hook own the position.
      if (el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_BOTTOM_PX) {
        anchorRef.current = null
      }
      return
    }
    if (!anchorRef.current) anchorRef.current = { height: el.scrollHeight, firstId }
    prefetchOlder(session.id)
  }
  const onLogScroll = (event: UIEvent<HTMLDivElement>) => {
    onScroll(event)
    maybeLoadOlder(event.currentTarget)
  }
  // First open: warm the pages before the ones on screen, so the first gesture
  // upward already has somewhere to go.
  useEffect(() => {
    if (!session.bodyLoaded || warmedRef.current === session.id) return
    const el = listRef.current
    if (!el || !history?.hasMore) return
    if (el.scrollHeight <= el.clientHeight + LOAD_OLDER_TOP_PX) return
    warmedRef.current = session.id
    anchorRef.current = { height: el.scrollHeight, firstId }
    prefetchOlder(session.id)
  }, [session.bodyLoaded, session.id, history?.hasMore, firstId, listRef, prefetchOlder])
  useLayoutEffect(() => {
    const anchor = anchorRef.current
    const el = listRef.current
    if (!anchor || !el || firstId === anchor.firstId) return
    // Following the end: the next frame re-pins the bottom, and nudging here
    // would read as an upward scroll and detach the follow.
    const wasAtBottom = anchor.height - el.scrollTop - el.clientHeight <= NEAR_BOTTOM_PX
    anchor.firstId = firstId
    if (!wasAtBottom) el.scrollTop += el.scrollHeight - anchor.height
    anchor.height = el.scrollHeight
  }, [firstId, listRef])
  // Nothing older will arrive — release the anchor so a later unrelated content
  // change is not mistaken for a prepend.
  useEffect(() => {
    if (!history?.hasMore) anchorRef.current = null
  }, [history?.hasMore])
  const streamedLast =
    running && last?.role === 'assistant' && (liveActive || last.text || last.thinking?.length)
      ? {
          ...appendText(last, live.text),
          thinking: [...(last.thinking ?? []), ...live.thinking],
        }
      : last

  return (
    <UiSlot id="chat.thread">
      <div className="thread">
        <UiSlot id="chat.thread-head">
          <div className="thread-head">
            <button
              type="button"
              className="who who-trigger"
              aria-haspopup="dialog"
              aria-expanded={workspaceOpen}
              title="切换会话或项目 · Ctrl/Cmd+P"
              onClick={() => togglePopover('workspace')}
            >
              <strong>{session.title}</strong>
              <span>{project?.name}</span>
            </button>
            <div className="thread-head-side">
              <TasksMicroCounter />
              <UiSlot id="chat.context">
                <ContextCard />
              </UiSlot>
              <BrandMark />
            </div>
          </div>
        </UiSlot>
        <UiSlot id="chat.goal">
          <GoalStatusBar />
        </UiSlot>
        <div className="log-wrap">
          <UiSlot id="chat.log">
            <div className="log" ref={listRef} onScroll={onLogScroll}>
              {history?.hasMore || loadingOlder ? (
                <div className="history-more" aria-live="polite">
                  <span className={loadingOlder ? 'history-more-hint busy' : 'history-more-hint'}>
                    {loadingOlder ? '载入更早…' : '向上滚动加载更早消息'}
                  </span>
                </div>
              ) : null}
              {session.messages.map((message, index) => {
                // A background task reports itself as a user message; drawing
                // that as the person's bubble would be a lie the model itself
                // was told not to believe.
                const notice = message.role === 'user' ? parseTaskNotice(message.text) : null
                if (notice) {
                  return (
                    <UiSlot key={message.id} id="transcript.task-notice">
                      <TaskNoticeCard notice={notice} />
                    </UiSlot>
                  )
                }
                return message.role === 'user' ? (
                  <UiSlot key={message.id} id="transcript.user">
                    <div className="user-turn">
                      {message.attachments?.length ? (
                        <AttachmentChips items={message.attachments} />
                      ) : null}
                      {(() => {
                        // A slash command names the turn; its expansion belongs
                        // to the model, never to the person's bubble.
                        const echo = splitSlashEcho(message.text)
                        return echo ? (
                          <SlashTurn echo={echo} />
                        ) : (
                          <UserMessage
                            text={message.text}
                            editable={!running}
                            droppedHistoryAttachments={Boolean(
                              message.attachments?.some((a) => !a.id),
                            )}
                            onEditSubmit={(nextText) => editAndResend(message.id, nextText)}
                          />
                        )
                      })()}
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
                )
              })}
              <ParallelCards />
              <QuickReplies sessionId={session.id} running={running} />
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
                  {turnElapsedMs != null || turnEndedLabel ? (
                    <span className="turn-footer-meta" title={turnEndedTitle}>
                      {turnElapsedMs != null ? (
                        <span className="turn-footer-elapsed">
                          耗时 {formatRunDuration(turnElapsedMs)}
                        </span>
                      ) : null}
                      {turnElapsedMs != null && turnEndedLabel ? (
                        <span aria-hidden="true">·</span>
                      ) : null}
                      {turnEndedLabel ? (
                        <span className="turn-footer-ended">{turnEndedLabel}</span>
                      ) : null}
                    </span>
                  ) : null}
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
