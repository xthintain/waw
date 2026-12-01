/**
 * Run status overview above the composer.
 * Shows a full trail of thinking / tool steps (not assistant body text).
 * Overflow scrolls horizontally (wheel → pan); no scrollbar chrome.
 */
import { useEffect, useLayoutEffect, useRef, type WheelEvent } from 'react'
import { formatRunDuration } from '../lib/run-clock-format'
import { isBodyPhase } from '../lib/run-steps'
import { UiSlot } from '../plugin/UiSlot'
import { sessionOwnsRun, sessionRun, useDesktop } from '../store'
import type { LastRunSummary, RunTrailStep } from '../types'

const EMPTY_TRAIL: RunTrailStep[] = []

/** Stable 0.1s steps so a delayed tick never prints an awkward 0.5/0.8 jump. */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.floor(ms / 100) * 100)}ms`
  const tenths = Math.floor(ms / 100) / 10
  if (tenths < 60) return `${tenths.toFixed(1)}s`
  const totalSec = Math.floor(ms / 1000)
  const m = Math.floor(totalSec / 60)
  const rest = totalSec % 60
  return `${m}:${String(rest).padStart(2, '0')}`
}

/** Terminal label for the status line once the run is over. */
export function lastRunLabel(run: LastRunSummary): string {
  if (run.outcome === 'error') return '出错'
  if (run.outcome === 'interrupted') return '已中断'
  return '已完成'
}

/** The newest tool step still in flight; the loop runs one tool at a time. */
function findOpenStep(trail: RunTrailStep[]): RunTrailStep | null {
  for (let i = trail.length - 1; i >= 0; i -= 1) {
    const step = trail[i]!
    if (step.startedAt != null && step.endedAt == null) return step
  }
  return null
}

export function RunStatus() {
  const { state, session } = useDesktop()
  // The host runs one conversation. Another session's run must never paint
  // this one's status bar or clock.
  const ownsRun = sessionOwnsRun(state, session.id)
  const live = sessionRun(state, session.id)
  const runPhase = ownsRun ? (live?.phase ?? null) : null
  const runStartedAt = ownsRun ? (live?.startedAt ?? null) : null
  // The outcome line belongs to the conversation the run belonged to. It stays
  // until the next run so a finished duration is readable, like the web agent's
  // run status.
  const lastRun = !ownsRun && state.lastRun?.sessionId === session.id ? state.lastRun : null
  // The trail is per conversation and lives in the store: switching away and
  // back must show what the run did, not an empty strip. A fresh run in this
  // conversation clears it (reducer's `running` case).
  // Recorded by the event mapping (`tui-feed-map`), not by this component: a
  // conversation's steps must accrue whether or not it is the one on screen.
  const trail = state.runTrailBySession[session.id] ?? EMPTY_TRAIL
  const trailRef = useRef<HTMLDivElement>(null)
  const timeRef = useRef<HTMLSpanElement>(null)
  // Every tool step keeps its own clock: ticking while it runs, then frozen at
  // the duration the kernel measured. Without it a 60 s tool looked exactly
  // like a stalled app — the strip named the step but never moved.
  const liveStep = ownsRun ? findOpenStep(trail) : null
  const stepStartedAt = liveStep?.startedAt ?? null
  const stepTimeRef = useRef<HTMLSpanElement>(null)

  // Drive the clock via the DOM — React setState every 250ms was starved by
  // heavy transcript updates, so the label jumped 0.5s / 0.8s at a time.
  useEffect(() => {
    const el = timeRef.current
    if (runStartedAt == null || !el) {
      if (el) el.textContent = ''
      return
    }
    // Hundredths only change the label under a minute; past that the 100ms tick
    // would rewrite the same string nine times out of ten. Compare first.
    const tick = () => {
      const next = formatRunDuration(Math.max(0, Date.now() - runStartedAt))
      if (el.textContent !== next) el.textContent = next
    }
    tick()
    if (!ownsRun) return
    const id = window.setInterval(tick, 100)
    return () => window.clearInterval(id)
  }, [ownsRun, runStartedAt])

  // Same DOM-driven tick as the run clock: a 100 ms setState is starved by the
  // transcript's own updates, and the step label must not stutter.
  useEffect(() => {
    const el = stepTimeRef.current
    if (stepStartedAt == null || !el) {
      if (el) el.textContent = ''
      return
    }
    const tick = () => {
      const next = formatDuration(Math.max(0, Date.now() - stepStartedAt))
      if (el.textContent !== next) el.textContent = next
    }
    tick()
    const id = window.setInterval(tick, 100)
    return () => window.clearInterval(id)
  }, [stepStartedAt])

  // Keep the newest step in view when the trail grows.
  useLayoutEffect(() => {
    const host = trailRef.current
    if (!host) return
    host.scrollLeft = host.scrollWidth
  }, [trail.length])

  const onTrailWheel = (event: WheelEvent<HTMLDivElement>) => {
    const host = trailRef.current
    if (!host) return
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
    if (delta === 0) return
    const max = host.scrollWidth - host.clientWidth
    if (max <= 0) return
    event.preventDefault()
    host.scrollLeft = Math.max(0, Math.min(max, host.scrollLeft + delta))
  }

  // The slot stays mounted while idle so a plugin can put its own status row
  // above the composer even when the shell has nothing to report.
  if (!ownsRun && !runPhase && trail.length === 0 && !lastRun)
    return <UiSlot id="chat.run-status" />

  // A finished run keeps its trail so the conversation can still be read, but
  // the trail is history: the outcome has to be stated even when steps fill the
  // strip. Without this the bar read like a live run that froze at its clock.
  const terminal = !ownsRun ? lastRun : null

  return (
    <UiSlot id="chat.run-status">
      <div className="run-status" role="status" aria-live="polite" data-outcome={terminal?.outcome}>
        {ownsRun ? <i className="run-status-spin" aria-hidden /> : null}
        {terminal ? (
          <span className="run-status-label" data-outcome={terminal.outcome}>
            {lastRunLabel(terminal)}
          </span>
        ) : null}
        <div className="run-status-trail" ref={trailRef} onWheel={onTrailWheel}>
          {trail.length === 0 ? (
            terminal ? null : (
              <span className="run-status-label">
                {ownsRun
                  ? isBodyPhase(runPhase)
                    ? '运行中'
                    : runPhase || '运行中'
                  : runPhase || '已完成'}
              </span>
            )
          ) : (
            trail.map((step, i) => {
              const live = step === liveStep
              // A step's own cost, once it is over. Tiny calls stay bare —
              // a wall of `0.1s` says nothing, a `25.0s` answers the question.
              const frozen =
                live || step.startedAt == null
                  ? null
                  : (step.durationMs ??
                    (step.endedAt != null ? Math.max(0, step.endedAt - step.startedAt) : null))
              // One puzzle piece per step. The seam between two pieces carries
              // the interlocking knob (CSS `::before`), so the trail reads as
              // pieces fitted together instead of "A → B → C". The step's own
              // clock rides inside its piece, after the (truncatable) label.
              return (
                <span
                  key={step.id}
                  className="run-status-piece"
                  data-current={i === trail.length - 1 && ownsRun ? '1' : undefined}
                  title={step.label}
                >
                  <span className="run-status-piece-label">{step.label}</span>
                  {live ? (
                    <span className="run-status-step-time" data-live="1" ref={stepTimeRef} />
                  ) : frozen != null && frozen >= 1_000 ? (
                    <span className="run-status-step-time">{formatDuration(frozen)}</span>
                  ) : null}
                </span>
              )
            })
          )}
        </div>
        {runStartedAt != null ? (
          <span className="run-status-time" ref={timeRef} />
        ) : lastRun?.elapsedMs != null ? (
          <span className="run-status-time">{formatRunDuration(lastRun.elapsedMs)}</span>
        ) : null}
      </div>
    </UiSlot>
  )
}
