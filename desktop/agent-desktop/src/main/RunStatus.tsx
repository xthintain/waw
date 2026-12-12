/**
 * Run status overview above the composer.
 *
 * Non-linear single-focus layout: gives the full row width to the latest step's
 * description (which can be long) instead of chaining nodes horizontally, while
 * tucking prior steps into an upward-growing history drawer (`N 步 ▴`).
 */
import { useEffect, useRef, useState } from 'react'
import { formatRunDuration } from '../lib/run-clock-format'
import { isBodyPhase, stepFromPhase, THINKING_STEP_LABEL } from '../lib/run-steps'
import { useThinkingPhrase } from '../lib/use-thinking-phrase'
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
  const ownsRun = sessionOwnsRun(state, session.id)
  const live = sessionRun(state, session.id)
  const runPhase = ownsRun ? (live?.phase ?? null) : null
  const runStartedAt = ownsRun ? (live?.startedAt ?? null) : null
  const lastRun = !ownsRun && state.lastRun?.sessionId === session.id ? state.lastRun : null
  const trail = state.runTrailBySession[session.id] ?? EMPTY_TRAIL
  const latest = trail.length > 0 ? trail[trail.length - 1]! : null
  // Only while the model is actually thinking: a finished think keeps its step
  // at the end of the trail, and reading a pun while the answer streams would
  // say the wrong thing about what the run is doing.
  const thinkingLive = ownsRun && stepFromPhase(runPhase ?? '') === THINKING_STEP_LABEL
  const livePhrase = useThinkingPhrase(thinkingLive, `${session.id}:${runStartedAt ?? 0}`)
  const [historyOpen, setHistoryOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const timeRef = useRef<HTMLSpanElement>(null)
  // Every tool step keeps its own clock: ticking while it runs, then frozen at
  // the duration the kernel measured. Without it a 60 s tool looked exactly
  // like a stalled app — the strip named the step but never moved.
  const liveStep = ownsRun ? findOpenStep(trail) : null
  const stepStartedAt = liveStep?.startedAt ?? null
  const stepTimeRef = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    const el = timeRef.current
    if (runStartedAt == null || !el) {
      if (el) el.textContent = ''
      return
    }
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

  // Close the history drawer when switching sessions or starting a new run.
  useEffect(() => {
    setHistoryOpen(false)
  }, [session.id, runStartedAt])

  useEffect(() => {
    if (trail.length <= 1) setHistoryOpen(false)
  }, [trail.length])

  useEffect(() => {
    if (!historyOpen) return
    const onPointerDown = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setHistoryOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setHistoryOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [historyOpen])

  if (!ownsRun && !runPhase && trail.length === 0 && !lastRun)
    return <UiSlot id="chat.run-status" />

  const terminal = !ownsRun ? lastRun : null
  const fallbackLabel = ownsRun
    ? isBodyPhase(runPhase)
      ? '运行中'
      : runPhase || '运行中'
    : runPhase || '已完成'
  // A finished think leaves its step at the end of the trail. While the answer
  // streams the strip names the current beat; once the run is over the outcome
  // word already says what happened, so the step word is left out entirely.
  const trailHeadline = latest
    ? latest.label === THINKING_STEP_LABEL
      ? ownsRun && isBodyPhase(runPhase)
        ? '回复中'
        : null
      : latest.label
    : terminal
      ? null
      : fallbackLabel
  const headline = livePhrase ?? trailHeadline
  // The latest step's own cost, frozen once it is over. The live step is
  // ticked in the headline; tiny calls stay bare (a wall of `0.1s` says
  // nothing, a `25.0s` answers the question).
  const latestFrozen =
    latest && latest !== liveStep && latest.startedAt != null
      ? (latest.durationMs ??
        (latest.endedAt != null ? Math.max(0, latest.endedAt - latest.startedAt) : null))
      : null

  return (
    <UiSlot id="chat.run-status">
      <div
        className="run-status"
        ref={wrapRef}
        data-outcome={terminal?.outcome}
        data-open={historyOpen ? '1' : '0'}
      >
        {historyOpen && trail.length > 1 ? (
          <div className="run-status-drawer" role="region" aria-label="本轮执行步骤">
            <div className="run-status-drawer-head">
              <span>本轮执行轨迹</span>
              <span className="run-status-drawer-count">{trail.length} 步</span>
            </div>
            <ol className="run-status-drawer-list">
              {trail.map((step, i) => {
                const isCurrent = i === trail.length - 1 && ownsRun
                const frozen =
                  step === liveStep || step.startedAt == null
                    ? null
                    : (step.durationMs ??
                      (step.endedAt != null ? Math.max(0, step.endedAt - step.startedAt) : null))
                return (
                  <li
                    key={step.id}
                    className="run-status-drawer-item"
                    data-current={isCurrent ? '1' : undefined}
                  >
                    <span className="run-status-drawer-idx">{i + 1}</span>
                    <span className="run-status-drawer-text">{step.label}</span>
                    {frozen != null && frozen >= 1_000 ? (
                      <span className="run-status-drawer-time">{formatDuration(frozen)}</span>
                    ) : null}
                  </li>
                )
              })}
            </ol>
          </div>
        ) : null}

        {ownsRun ? <i className="run-status-spin" aria-hidden /> : null}
        {terminal ? (
          <span className="run-status-label" data-outcome={terminal.outcome}>
            {lastRunLabel(terminal)}
          </span>
        ) : null}
        <div
          className="run-status-current"
          title={headline ?? undefined}
          role="status"
          aria-live="polite"
        >
          {headline ? (
            <span className="run-status-step" data-current={ownsRun ? '1' : undefined}>
              <span className="run-status-step-label">
                {livePhrase ? (
                  <>
                    {/* Decoration for the eye only: the live region keeps
                        announcing the phase word, not a new pun every 5 s. */}
                    <span aria-hidden="true">{livePhrase}</span>
                    <span className="sr-only">{THINKING_STEP_LABEL}</span>
                  </>
                ) : (
                  headline
                )}
              </span>
              {latest === liveStep ? (
                <span className="run-status-step-time" data-live="1" ref={stepTimeRef} />
              ) : latestFrozen != null && latestFrozen >= 1_000 ? (
                <span className="run-status-step-time">{formatDuration(latestFrozen)}</span>
              ) : null}
            </span>
          ) : null}
        </div>

        {trail.length > 1 ? (
          <button
            type="button"
            className="run-status-steps-btn"
            aria-expanded={historyOpen}
            onClick={() => setHistoryOpen((v) => !v)}
          >
            <span>{trail.length} 步</span>
            <span className="run-status-steps-caret" aria-hidden>
              ▴
            </span>
          </button>
        ) : null}

        {runStartedAt != null ? (
          <span className="run-status-time" ref={timeRef} />
        ) : lastRun?.elapsedMs != null ? (
          <span className="run-status-time">{formatRunDuration(lastRun.elapsedMs)}</span>
        ) : null}
      </div>
    </UiSlot>
  )
}
