/** 对齐 web ThinkingBlock：默认折叠；流式显示「思考中」与耗时。 */
import { useEffect, useState } from 'react'
import { formatIntegerSeconds } from '../lib/run-clock-format'
import { UiSlot } from '../plugin/UiSlot'
import { useAppSettings } from '../settings/app-settings'
import type { ThinkingPart } from '../types'
import { CollapseTail } from './CollapseTail'

export function normalizeThinkingText(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function formatDuration(startedAt: number, finishedAt?: number, now = Date.now()): string {
  const ms = Math.max(0, (finishedAt ?? now) - startedAt)
  return formatIntegerSeconds(ms, 'colon')
}

export function ThinkingBlock({ block }: { block: ThinkingPart }) {
  const [settings] = useAppSettings()
  const ambient = settings.toolCardStyle === 'ambient'
  const streaming = block.status === 'streaming'
  const [open, setOpen] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!streaming) return
    const tick = () => {
      if (document.visibilityState === 'visible') setNow(Date.now())
    }
    const id = window.setInterval(tick, 1000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      window.clearInterval(id)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [streaming])

  const finishedAt =
    typeof block.finishedAt === 'number' && Number.isFinite(block.finishedAt)
      ? block.finishedAt
      : undefined
  const hasTiming = streaming
    ? block.startedAt > 0
    : block.startedAt > 0 || finishedAt !== undefined
  const duration = hasTiming
    ? formatDuration(block.startedAt, streaming ? undefined : finishedAt, now)
    : ''
  const preview = normalizeThinkingText(block.text).slice(0, 72)

  return (
    <UiSlot id="thinking.block">
      <div
        className={`think-card${open ? ' is-open' : ''}`}
        data-style={settings.toolCardStyle}
        data-streaming={streaming ? '1' : '0'}
      >
        <button
          type="button"
          className="think-card-head"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
        >
          {ambient ? (
            <i className="think-ambient-dot" data-streaming={streaming ? '1' : '0'} aria-hidden />
          ) : (
            <span className="think-card-mark" aria-hidden>
              ✦
            </span>
          )}
          <span className="think-card-title">
            {ambient ? (streaming ? '思考中' : '思考') : streaming ? 'Thinking' : 'Thought'}
          </span>
          {!open && preview ? (
            <span className="think-card-preview" title={preview}>
              {preview}
            </span>
          ) : (
            <span className="think-card-spacer" />
          )}
          <span className="think-card-time">
            {duration}
            {streaming ? '…' : ''}
          </span>
          <span className="think-card-chevron" data-open={open ? '1' : '0'} aria-hidden>
            {ambient ? '▸' : '▾'}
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
