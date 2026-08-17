/** 正文内思考块：默认折叠；流式时标题显示「思考中」与实时耗时，内容需手动展开。 */
import { useEffect, useState } from 'react'
import type { AssistantThinkingBlock } from '../../lib/assistant-blocks'
import { AccordionChevron } from '../ui/chrome'

function formatDuration(startedAt: number, finishedAt?: number): string {
  const end = finishedAt ?? Date.now()
  const ms = Math.max(0, end - startedAt)
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

export function ThinkingBlock({ block }: { block: AssistantThinkingBlock }) {
  const streaming = block.status === 'streaming'
  const [open, setOpen] = useState(false)
  // 用 setInterval 每 1s 更新；页面不可见时暂停，避免后台持续高频 setState 拖累主线程（弹窗输入因此卡顿）。
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!streaming) return
    const tick = () => {
      if (document.visibilityState === 'visible') {
        setNow(Date.now())
      }
    }
    const id = window.setInterval(tick, 1000)
    return () => window.clearInterval(id)
  }, [streaming])

  const duration = formatDuration(block.startedAt, streaming ? now : block.finishedAt)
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
          {streaming ? '思考中' : '思考'}
        </span>
        <span className="not-italic font-[family-name:var(--font-sans)] text-amber-700/60">
          {duration}
          {streaming ? '…' : ''}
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
            {streaming ? <span className="animate-pulse text-amber-700/50">▍</span> : null}
          </div>
        </div>
      )}
    </div>
  )
}
