/** 对齐 web ThinkingBlock：默认折叠；流式显示「思考中」与耗时。 */
import { useEffect, useState } from 'react'
import { UiSlot } from '../plugin/UiSlot'
import type { ThinkingPart } from '../types'
import { CollapseTail } from './CollapseTail'

function formatDuration(startedAt: number, finishedAt?: number, now = Date.now()): string {
  const ms = Math.max(0, (finishedAt ?? now) - startedAt)
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

export function ThinkingBlock({ block }: { block: ThinkingPart }) {
  const streaming = block.status === 'streaming'
  const [open, setOpen] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!streaming) return
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') setNow(Date.now())
    }, 1000)
    return () => window.clearInterval(id)
  }, [streaming])

  const duration = formatDuration(block.startedAt, streaming ? undefined : block.finishedAt, now)
  const preview = block.text.replace(/\s+/g, ' ').trim().slice(0, 72)

  return (
    <UiSlot id="thinking.block">
      <div className="think-card">
        <button
          type="button"
          className="think-card-head"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
        >
          <span className="think-card-mark" aria-hidden>
            ✦
          </span>
          <span className="think-card-title">{streaming ? 'Thinking' : 'Thought'}</span>
          <span className="think-card-time">
            {duration}
            {streaming ? '…' : ''}
          </span>
          {!open && preview ? (
            <span className="think-card-preview" title={preview}>
              {preview}
            </span>
          ) : (
            <span className="think-card-spacer" />
          )}
          <span className="think-card-chevron" data-open={open ? '1' : '0'}>
            ▾
          </span>
        </button>
        {open ? (
          <div className="think-card-body">
            {block.text}
            {streaming ? <span className="think-card-caret">▍</span> : null}
          </div>
        ) : null}
        {open ? <CollapseTail onClick={() => setOpen(false)} /> : null}
      </div>
    </UiSlot>
  )
}
