/** 正文内思考块：耗时跟所在对话一轮走；对话打断/结束后不再单独计时。 */
import { useEffect, useState } from 'react'
import type { AssistantThinkingBlock } from '../../lib/assistant-blocks'
import { AccordionChevron } from '../ui/chrome'

function formatDuration(startedAt: number, finishedAt?: number): string {
  const end = finishedAt ?? Date.now()
  const totalSec = Math.max(0, Math.floor((end - startedAt) / 1000))
  if (totalSec < 60) return `${totalSec}s`
  const m = Math.floor(totalSec / 60)
  const s = totalSec % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

/**
 * 陈旧保护：异常终止/服务端重启可能遗留 status=streaming 的思考块。
 * 超过该时长仍未收到任何新分片，视为已终止，直接显示「已结束」而非继续计时
 * （曾出现 243621.1s 这类离谱数字）。
 */
const MAX_LIVE_THINKING_MS = 2 * 60 * 60 * 1000

export function ThinkingBlock({
  block,
  turnStreaming = true,
}: {
  block: AssistantThinkingBlock
  /** 所在 assistant 消息是否仍在本轮对话中；false 时与工具卡一样立刻停表 */
  turnStreaming?: boolean
}) {
  const stale = Date.now() - block.startedAt > MAX_LIVE_THINKING_MS
  const live = turnStreaming && block.status === 'streaming' && !stale
  /**
   * 显示「已结束」而非耗时的两种情形：
   * 1) 已定稿但无结束时间（残留草稿收敛）；
   * 2) 超过陈旧阈值仍未收到新分片（异常终止/服务端重启遗留）。
   * 否则会按 startedAt 算出「243621.1s」这类无意义数字。
   */
  const endedWithoutTiming =
    !live && (stale || (block.status === 'done' && block.finishedAt === undefined))
  const [open, setOpen] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!live) return
    const tick = () => {
      if (document.visibilityState === 'visible') {
        setNow(Date.now())
      }
    }
    const id = window.setInterval(tick, 1000)
    return () => window.clearInterval(id)
  }, [live])

  const duration = live
    ? formatDuration(block.startedAt, now)
    : endedWithoutTiming
      ? null
      : formatDuration(block.startedAt, block.finishedAt ?? now)
  const preview = block.text.replace(/\s+/g, ' ').trim().slice(0, 72)

  return (
    <div className="chat-thinking overflow-hidden rounded-xl border border-amber-200/70 bg-amber-50/50 text-left shadow-[var(--shadow-field)]">
      <button
        type="button"
        className="ui-accordion-trigger px-3 py-2 text-xs text-amber-900/90 hover:bg-amber-100/50"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <span aria-hidden className="text-[13px] not-italic">
          ✦
        </span>
        <span className="font-medium not-italic font-[family-name:var(--font-sans)]">
          {live ? '思考中' : '思考'}
        </span>
        <span className="not-italic font-[family-name:var(--font-sans)] text-amber-700/60">
          {duration ?? '已结束'}
          {live ? '…' : ''}
        </span>
        {!open && preview ? (
          <span
            className="chat-thinking-preview min-w-0 flex-1 truncate text-[11px] text-amber-800/55"
            title={preview}
          >
            {preview}
          </span>
        ) : (
          <span className="flex-1" />
        )}
        <AccordionChevron expanded={open} className="text-amber-700/50 not-italic" />
      </button>
      {open && (
        <div className="border-t border-amber-200/60 bg-amber-50/30 px-3 py-2">
          <div className="chat-thinking-body max-h-56 overflow-auto whitespace-pre-wrap break-words">
            {block.text}
            {live ? <span className="animate-pulse text-amber-700/50">▍</span> : null}
          </div>
        </div>
      )}
    </div>
  )
}
