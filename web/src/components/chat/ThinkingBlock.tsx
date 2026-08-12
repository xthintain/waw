/** 正文内思考块：默认折叠；流式时标题显示「思考中」与实时耗时，内容需手动展开。 */
import { useEffect, useState } from 'react'
import type { AssistantThinkingBlock } from '../../lib/assistant-blocks'

function formatDuration(startedAt: number, finishedAt?: number): string {
  const end = finishedAt ?? Date.now()
  const ms = Math.max(0, end - startedAt)
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

export function ThinkingBlock({ block }: { block: AssistantThinkingBlock }) {
  const streaming = block.status === 'streaming'
  const [open, setOpen] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!streaming) return
    const id = window.setInterval(() => setNow(Date.now()), 200)
    return () => window.clearInterval(id)
  }, [streaming])

  const duration = formatDuration(block.startedAt, streaming ? now : block.finishedAt)
  const preview = block.text.replace(/\s+/g, ' ').trim().slice(0, 72)

  return (
    <div className="overflow-hidden rounded-md border border-amber-200/70 bg-amber-50/40 text-left">
      <button
        type="button"
        className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-xs text-amber-900/90 hover:bg-amber-100/40"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <span aria-hidden className="text-[13px]">
          ✦
        </span>
        <span className="font-medium">{streaming ? '思考中' : '思考'}</span>
        <span className="text-amber-700/60">
          {duration}
          {streaming ? '…' : ''}
        </span>
        {!open && preview ? (
          <span
            className="min-w-0 flex-1 truncate font-mono text-[11px] text-amber-800/50"
            title={preview}
          >
            {preview}
          </span>
        ) : (
          <span className="flex-1" />
        )}
        <span className="shrink-0 text-amber-700/50">{open ? '▾' : '▸'}</span>
      </button>
      {open && (
        <div className="border-t border-amber-200/60 px-2.5 py-2">
          <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words font-mono text-[12px] leading-5 text-amber-950/80">
            {block.text}
            {streaming ? <span className="animate-pulse text-amber-700/50">▍</span> : null}
          </pre>
        </div>
      )}
    </div>
  )
}
