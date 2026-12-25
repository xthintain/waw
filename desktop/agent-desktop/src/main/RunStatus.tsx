/**
 * Silent chat-top status seam above the composer.
 *
 * Active tool progress and normal completion are shown directly by the unboxed
 * breathing tool rows in the transcript; duplicating a top/composer status row
 * breaks the Pillar 0 visual hierarchy. Only terminal failures/interruptions
 * render a quiet single-line notice, while `<UiSlot id="chat.run-status" />`
 * stays mounted unconditionally for plugins.
 */
import { formatIntegerSeconds, formatRunDuration } from '../lib/run-clock-format'
import { UiSlot } from '../plugin/UiSlot'
import { sessionOwnsRun, useDesktop } from '../store'
import type { LastRunSummary } from '../types'

/** Integer-second step/tool duration (`0s`, `12s`, `1:05`), no decimals. */
export function formatDuration(ms: number): string {
  return formatIntegerSeconds(ms, 'colon')
}

/** Terminal label for the status line once the run is over. */
export function lastRunLabel(run: LastRunSummary): string {
  if (run.outcome === 'error') return '出错'
  if (run.outcome === 'interrupted') return '已中断'
  return '已完成'
}

export function RunStatus() {
  const { state, session } = useDesktop()
  const ownsRun = sessionOwnsRun(state, session.id)
  const lastRun = !ownsRun && state.lastRun?.sessionId === session.id ? state.lastRun : null
  const terminal =
    lastRun && (lastRun.outcome === 'error' || lastRun.outcome === 'interrupted') ? lastRun : null

  if (!terminal) return <UiSlot id="chat.run-status" />

  return (
    <UiSlot id="chat.run-status">
      <div className="run-status" data-outcome={terminal.outcome} role="status" aria-live="polite">
        <span className="run-status-label" data-outcome={terminal.outcome}>
          {lastRunLabel(terminal)}
        </span>
        {terminal.elapsedMs != null ? (
          <span className="run-status-time">{formatRunDuration(terminal.elapsedMs)}</span>
        ) : null}
      </div>
    </UiSlot>
  )
}
