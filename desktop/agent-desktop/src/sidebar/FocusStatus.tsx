/**
 * Run state in the focus head: one dot, one word, and the clock.
 *
 * The rail has no room for the standard trail strip, so this keeps only what a
 * reader glancing left needs — is it working, on what kind of step, for how
 * long — and states the outcome afterwards (`已完成 / 出错 / 已中断`) instead of
 * leaving the dot to cool into an ambiguous mint.
 */
import { useEffect, useRef } from 'react'
import { formatRunDuration } from '../lib/run-clock-format'
import { sessionOwnsRun, sessionRun, useDesktop } from '../store'
import { focusRunStatus } from './focus-run'

export function FocusStatus() {
  const { state, session } = useDesktop()
  const running = sessionOwnsRun(state, session.id)
  const live = running ? sessionRun(state, session.id) : null
  // The outcome belongs to the conversation the run belonged to; a run in
  // another chat must not paint its result here.
  const lastRun = !running && state.lastRun?.sessionId === session.id ? state.lastRun : null
  const status = focusRunStatus(running, live?.phase ?? null, lastRun)
  const startedAt = live?.startedAt ?? null
  const timeRef = useRef<HTMLSpanElement>(null)

  // Same DOM-clock reasoning as the standard bar: state updates every 250ms
  // were starved by streaming renders, so the label moved in visible jumps.
  useEffect(() => {
    const el = timeRef.current
    if (startedAt == null || !el) {
      if (el) el.textContent = ''
      return
    }
    const tick = () => {
      const next = formatRunDuration(Math.max(0, Date.now() - startedAt))
      if (el.textContent !== next) el.textContent = next
    }
    tick()
    const id = window.setInterval(tick, 100)
    return () => window.clearInterval(id)
  }, [startedAt])

  return (
    <span
      className="focus-status"
      data-state={status.state}
      role="status"
      aria-live="polite"
      aria-label={`${status.label}${status.elapsedMs != null ? ` ${formatRunDuration(status.elapsedMs)}` : ''}`}
    >
      <span className={`focus-live${running ? ' is-running' : ''}`} aria-hidden="true" />
      <span className="focus-status-label">{status.label}</span>
      {startedAt != null ? (
        <span className="focus-status-time" ref={timeRef} />
      ) : status.elapsedMs != null ? (
        <span className="focus-status-time">{formatRunDuration(status.elapsedMs)}</span>
      ) : null}
    </span>
  )
}
