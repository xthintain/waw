/**
 * The focus conversation: what was asked and what came back.
 *
 * The stage on the right is the work surface (diffs, console, tasks); this rail
 * is the thread a person reads. Tool calls and thinking stay on the stage, but
 * the assistant's words belong here — including the final answer, which used
 * to live only in the reducer and therefore vanished when the run ended.
 */
import { useCallback, useSyncExternalStore } from 'react'
import { getStreamSnapshot, subscribeStream, type StreamSnapshot } from '../agent/stream-store'
import { useStickToBottom } from '../lib/use-stick-to-bottom'
import { AttachmentChips } from '../main/AttachmentChips'
import { MarkdownBody } from '../main/MarkdownBody'
import { QuickReplies } from '../main/QuickReplies'
import { sessionOwnsRun, useDesktop } from '../store'
import type { ChatMessage } from '../types'

const EMPTY_STREAM: StreamSnapshot = { text: '', thinking: [] }

export function FocusLog() {
  const { state, session, regenerate } = useDesktop()
  const running = sessionOwnsRun(state, session.id)
  const subscribe = useCallback((cb: () => void) => subscribeStream(session.id, cb), [session.id])
  const live = useSyncExternalStore(
    subscribe,
    () => getStreamSnapshot(session.id),
    () => EMPTY_STREAM,
  )
  const last = session.messages[session.messages.length - 1]
  // The tail of a live reply lives in the stream store, not the reducer; fold
  // it into the last message the same way the standard transcript does.
  const tailText = running && last?.role === 'assistant' ? last.text + live.text : null
  const users = session.messages.filter((message) => message.role === 'user')
  const canRegenerate = !running && users.length > 0

  // Follow the newest words while they arrive, and after a reply lands.
  const streamKey = `${session.messages.length}:${last?.text?.length ?? 0}:${
    running ? 1 : 0
  }:${live.text.length}`
  const { listRef, onScroll, showJump, jumpToBottom } = useStickToBottom([streamKey], session.id)

  const turns: ChatMessage[] = session.messages.flatMap((message) => {
    if (message.role === 'user') return [message]
    const streamingLast = running && message.id === last?.id
    const text = message.id === last?.id && tailText != null ? tailText : message.text
    // The live placeholder has no words yet; still draw its caret so the
    // opening beat of a run is visible in the rail.
    return text || streamingLast ? [{ ...message, text }] : []
  })

  return (
    <div className="focus-log-wrap">
      <div className="focus-log" ref={listRef} onScroll={onScroll}>
        {users.length > 0 ? <div className="focus-thread" aria-hidden="true" /> : null}
        {session.messages.length === 0 ? (
          <p className="focus-empty">从一个问题开始，右栏会展开 agent 的工作。</p>
        ) : null}
        {turns.map((message) =>
          message.role === 'user' ? (
            <article key={message.id} className="focus-note">
              <span className="focus-note-dot" aria-hidden="true" />
              {message.attachments?.length ? <AttachmentChips items={message.attachments} /> : null}
              <p>{message.text}</p>
            </article>
          ) : (
            <article
              key={message.id}
              className="focus-reply"
              data-streaming={running && message.id === last?.id ? '1' : undefined}
            >
              <span className="focus-reply-dot" aria-hidden="true" />
              <div className="focus-reply-body">
                {message.text ? (
                  <MarkdownBody
                    text={message.text}
                    streaming={running && message.id === last?.id}
                  />
                ) : null}
                {running && message.id === last?.id ? (
                  <span className="stream-caret" aria-hidden>
                    ▋
                  </span>
                ) : null}
              </div>
            </article>
          ),
        )}
        <QuickReplies sessionId={session.id} running={running} />
        {canRegenerate ? (
          <button
            type="button"
            className="focus-regenerate"
            onClick={regenerate}
            title="重新运行上一轮提问"
          >
            <span aria-hidden>↻</span> 重新生成这一轮
          </button>
        ) : null}
      </div>
      {showJump ? (
        <button
          type="button"
          className="focus-jump"
          onClick={jumpToBottom}
          title="跳到最新"
          aria-label="跳到聊天底部"
        >
          <span aria-hidden>↓</span>
        </button>
      ) : null}
    </div>
  )
}
