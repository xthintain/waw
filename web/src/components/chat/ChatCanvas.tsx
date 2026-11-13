// 消息画布：独立订阅 chat-messages store。
// 策略：窗口内全量 flex 列表；顶哨兵触发 history_load。
// 消息数极大（≥ VIRTUAL_THRESHOLD）时再用 measureElement 虚拟化。
// 上翻稳定性：元素锚定还原 scroll，并避免影响消息行高度的内容延迟策略。
import { useCallback, useEffect, useLayoutEffect, useRef, type UIEvent } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import type { AttachmentRef } from '@waw/shared-types'
import { AuthImage } from '../AuthImage'
import { useChatMessages } from '../../stores/chat-messages.store'
import { AssistantMessageBody } from './AssistantMessageBody'
import { BtwCard } from './BtwCard'
import { ensureBlocks } from '../../lib/assistant-blocks'
import { parseBtwMessage } from '../../lib/btw'
import { captureAnchorTopInView, scrollDeltaToRestoreAnchor } from '../../lib/scroll-anchor'
import { useStickToBottom } from '../../lib/use-stick-to-bottom'

const DEFAULT_ROW_ESTIMATE = 96
/** 超过此条数才启用虚拟列表（窗口分页后通常用不到） */
const VIRTUAL_THRESHOLD = 120

export function ChatCanvas({
  sessionLoading,
  onLoadOlder,
  onRegenerateLast,
  regenerateLabel = '重新生成',
  regenerateWhenIdle = false,
  regenerateClassName = 'chat-regen-btn',
}: {
  sessionLoading: boolean
  onLoadOlder?: () => void
  onRegenerateLast?: () => void
  regenerateLabel?: string
  /** 仅在最新助手回复结束后显示（流式中不出现） */
  regenerateWhenIdle?: boolean
  regenerateClassName?: string
}) {
  const messages = useChatMessages((s) => s.messages)
  const hasMoreOlder = useChatMessages((s) => s.hasMoreOlder)
  const historyLoading = useChatMessages((s) => s.historyLoading)
  const {
    listRef,
    onScroll: onStickScroll,
    stickToBottom,
    showJumpToBottom,
  } = useStickToBottom([messages])
  const loadingLock = useRef(false)
  const useVirtual = messages.length >= VIRTUAL_THRESHOLD
  const prevScrollAnchor = useRef<{
    firstId: string | null
    height: number
    /** 上一帧首条消息顶部相对视口顶部 */
    anchorTopInView: number
  }>({
    firstId: null,
    height: 0,
    anchorTopInView: 0,
  })

  // 顶部插入更早消息后按锚点消息还原视口，避免跳到用户气泡/回复交界处
  useLayoutEffect(() => {
    const el = listRef.current
    if (!el) return
    const firstId = messages[0]?.id ?? null
    const prev = prevScrollAnchor.current
    const containerTop = el.getBoundingClientRect().top

    if (prev.firstId && firstId && prev.firstId !== firstId) {
      const anchor = el.querySelector(
        `[data-msg-id="${CSS.escape(prev.firstId)}"]`,
      ) as HTMLElement | null
      if (anchor) {
        const currentTopInView = captureAnchorTopInView({
          containerTop,
          anchorTop: anchor.getBoundingClientRect().top,
        })
        const delta = scrollDeltaToRestoreAnchor({
          previousTopInView: prev.anchorTopInView,
          currentTopInView,
        })
        if (delta !== 0) el.scrollTop += delta
      } else if (prev.height > 0) {
        const delta = el.scrollHeight - prev.height
        if (delta > 0) el.scrollTop += delta
      }
    }

    const firstEl = firstId
      ? (el.querySelector(`[data-msg-id="${CSS.escape(firstId)}"]`) as HTMLElement | null)
      : null
    prevScrollAnchor.current = {
      firstId,
      height: el.scrollHeight,
      anchorTopInView: firstEl
        ? captureAnchorTopInView({
            containerTop: el.getBoundingClientRect().top,
            anchorTop: firstEl.getBoundingClientRect().top,
          })
        : 0,
    }
  }, [messages, listRef])

  const virtualizer = useVirtualizer({
    count: useVirtual ? messages.length : 0,
    getScrollElement: () => listRef.current,
    estimateSize: () => DEFAULT_ROW_ESTIMATE,
    overscan: 6,
    getItemKey: (index) => messages[index]?.id ?? index,
    measureElement:
      typeof window !== 'undefined' ? (el) => el.getBoundingClientRect().height : undefined,
  })

  useEffect(() => {
    if (useVirtual) virtualizer.measure()
  }, [messages, useVirtual, virtualizer])

  const tryLoadOlder = useCallback(() => {
    if (!onLoadOlder || !hasMoreOlder || historyLoading || loadingLock.current) return
    const el = listRef.current
    if (!el || el.scrollTop > 80) return
    loadingLock.current = true
    onLoadOlder()
    window.setTimeout(() => {
      loadingLock.current = false
    }, 800)
  }, [onLoadOlder, hasMoreOlder, historyLoading, listRef])

  const handleScroll = useCallback(
    (e: UIEvent<HTMLDivElement>) => {
      onStickScroll(e)
      tryLoadOlder()
    },
    [onStickScroll, tryLoadOlder],
  )

  const renderBubble = (m: (typeof messages)[number]) => {
    const onlyWorkflowResult =
      m.role === 'assistant' && m.blocks?.length === 1 && m.blocks[0]?.kind === 'workflow_result'
    const hasToolBlock =
      m.role === 'assistant' && (m.blocks?.some((b) => b.kind === 'tool') ?? false)
    // `/btw <问题>` 的旁路提问：渲染成旁路卡，而不是普通右侧用户气泡。
    const btw = m.role === 'user' ? parseBtwMessage(m.text) : null
    const body =
      m.role === 'assistant' ? (
        <AssistantMessageBody blocks={ensureBlocks(m.blocks, m.text)} streaming={m.streaming} />
      ) : btw ? (
        <BtwCard question={btw.question} />
      ) : (
        <span className="whitespace-pre-wrap text-sm">{m.text}</span>
      )

    const lastAssistantIdx = (() => {
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i]?.role === 'assistant') return i
      }
      return -1
    })()
    const isLastAssistant = m.role === 'assistant' && messages.indexOf(m) === lastAssistantIdx

    return (
      <div
        data-msg-id={m.id}
        className={
          onlyWorkflowResult
            ? 'block max-w-full'
            : btw
              ? 'block max-w-full'
              : m.role === 'user'
                ? 'text-right'
                : m.role === 'system'
                  ? 'text-center'
                  : ''
        }
      >
        <div
          className={
            onlyWorkflowResult
              ? 'block max-w-full'
              : btw
                ? 'block max-w-full'
                : m.role === 'user'
                  ? 'chat-bubble-user'
                  : m.role === 'system'
                    ? 'chat-bubble-system'
                    : hasToolBlock
                      ? 'chat-bubble-assistant chat-bubble-assistant--tools'
                      : 'chat-bubble-assistant'
          }
        >
          {m.attachments && m.attachments.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-2">
              {m.attachments.map((a) => (
                <AttachmentChip key={a.id} a={a} dark={m.role === 'user' && !btw} />
              ))}
            </div>
          )}
          {body}
        </div>
        {isLastAssistant &&
        onRegenerateLast &&
        !onlyWorkflowResult &&
        (!regenerateWhenIdle || !m.streaming) ? (
          <div className="mt-1">
            <button
              type="button"
              className={regenerateClassName}
              onClick={onRegenerateLast}
              title={regenerateLabel === '刷新' ? '刷新本轮回复' : '重新生成这一轮'}
              aria-label={regenerateLabel === '刷新' ? '刷新' : '重新生成这一轮'}
            >
              {regenerateLabel === '刷新' ? (
                <svg
                  viewBox="0 0 24 24"
                  width="14"
                  height="14"
                  aria-hidden
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M3 12a9 9 0 1 0 3-6.7" />
                  <path d="M3 4v5h5" />
                </svg>
              ) : null}
              {regenerateLabel}
            </button>
          </div>
        ) : null}
      </div>
    )
  }

  if (!useVirtual) {
    return (
      <div className="chat-canvas-shell">
        <div
          ref={listRef}
          onScroll={handleScroll}
          className="chat-canvas"
          style={{ overflowAnchor: 'none' }}
        >
          <div className="chat-canvas-inner">
            {hasMoreOlder && (
              <div className="py-2 text-center text-xs text-[var(--color-ink-muted)]">
                {historyLoading ? '加载更早消息…' : '上滑加载更早消息'}
              </div>
            )}
            {messages.length === 0 && !sessionLoading && (
              <p className="chat-canvas-empty">拖入文件或输入消息开始</p>
            )}
            {messages.map((m) => (
              <div key={m.id}>{renderBubble(m)}</div>
            ))}
            <div aria-hidden className="h-px w-full shrink-0" />
          </div>
        </div>
        {showJumpToBottom ? <JumpToBottomButton onClick={stickToBottom} /> : null}
      </div>
    )
  }

  const items = virtualizer.getVirtualItems()
  return (
    <div className="chat-canvas-shell">
      <div
        ref={listRef}
        onScroll={handleScroll}
        className="chat-canvas"
        style={{ overflowAnchor: 'none' }}
      >
        {hasMoreOlder && (
          <div className="sticky top-0 z-10 py-1 text-center text-xs text-[var(--color-ink-muted)]">
            {historyLoading ? '加载更早消息…' : '上滑加载更早消息'}
          </div>
        )}
        <div
          style={{
            height: virtualizer.getTotalSize(),
            position: 'relative',
            width: '100%',
            padding: '1rem',
          }}
        >
          {items.map((vi) => {
            const m = messages[vi.index]
            if (!m) return null
            return (
              <div
                key={vi.key}
                data-index={vi.index}
                ref={virtualizer.measureElement}
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  transform: `translateY(${vi.start}px)`,
                  paddingBottom: '0.75rem',
                }}
              >
                {renderBubble(m)}
              </div>
            )
          })}
        </div>
      </div>
      {showJumpToBottom ? <JumpToBottomButton onClick={stickToBottom} /> : null}
    </div>
  )
}

function JumpToBottomButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      className="chat-jump-bottom"
      onClick={onClick}
      aria-label="回到底部"
      title="回到底部"
    >
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden>
        <path
          d="M6 9l6 6 6-6"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  )
}

export function AttachmentChip({ a, dark }: { a: AttachmentRef; dark?: boolean }) {
  const isImg = a.contentType.startsWith('image/')
  return (
    <a
      href={a.url}
      target="_blank"
      rel="noreferrer"
      className={
        dark
          ? 'chat-attach-chip chat-attach-chip--on-user'
          : 'chat-attach-chip chat-attach-chip--on-assistant'
      }
    >
      {isImg && a.thumbUrl ? (
        <AuthImage src={a.thumbUrl} alt={a.filename} className="h-8 w-8 rounded object-cover" />
      ) : (
        <span>📄</span>
      )}
      <span className="max-w-[120px] truncate">{a.filename}</span>
    </a>
  )
}
