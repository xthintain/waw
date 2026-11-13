/**
 * Run status overview above the composer.
 * Shows a full trail of thinking / tool steps (not assistant body text).
 * Overflow scrolls horizontally (wheel → pan); no scrollbar chrome.
 */
import { useEffect, useLayoutEffect, useRef, type WheelEvent } from 'react'
import { toolLabel } from '../fixtures'
import { formatRunDuration } from '../lib/run-clock-format'
import { UiSlot } from '../plugin/UiSlot'
import { sessionOwnsRun, sessionRun, useDesktop } from '../store'
import type { LastRunSummary, RunTrailStep, ToolCard } from '../types'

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

function activeTool(tools: ToolCard[]): ToolCard | null {
  for (let i = tools.length - 1; i >= 0; i -= 1) {
    if (tools[i].status === 'running') return tools[i]
  }
  return null
}

/** Body / prose phases — never shown in the status trail. */
function isBodyPhase(phase: string | null | undefined): boolean {
  if (!phase) return true
  return /回复|正文|输出中|writing|stream/i.test(phase)
}

export function stepFromPhase(phase: string): string | null {
  if (isBodyPhase(phase)) return null
  if (/思考|think/i.test(phase)) return 'thinking'
  if (/等待确认|hitl/i.test(phase)) return '等待确认'
  if (/生成中|^run$/i.test(phase)) return null
  if (/^工具\s*·|^完成\s*·|^失败\s*·/.test(phase)) return null
  return phase
}

function stepFromTool(tool: ToolCard): string {
  const desc = tool.description?.trim()
  if (desc && desc !== tool.name) return desc
  return toolLabel(tool.name)
}

/** Terminal label for the status line once the run is over. */
export function lastRunLabel(run: LastRunSummary): string {
  if (run.outcome === 'error') return '出错'
  if (run.outcome === 'interrupted') return '已中断'
  return '已完成'
}

export function RunStatus() {
  const { state, session, dispatch } = useDesktop()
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
  const trail = state.runTrailBySession[session.id] ?? EMPTY_TRAIL
  const trailRef = useRef<HTMLDivElement>(null)
  const timeRef = useRef<HTMLSpanElement>(null)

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

  const lastAssistant = [...session.messages].reverse().find((m) => m.role === 'assistant')
  const tool = ownsRun && lastAssistant ? activeTool(lastAssistant.tools) : null

  useEffect(() => {
    if (!ownsRun) return
    const label = tool ? stepFromTool(tool) : runPhase ? stepFromPhase(runPhase) : null
    if (!label) return
    dispatch({ type: 'run-trail-push', sessionId: session.id, label })
  }, [dispatch, ownsRun, runPhase, session.id, tool?.id, tool?.description, tool?.name])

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
      <div
        className="run-status"
        role="status"
        aria-live="polite"
        data-tool={tool ? '1' : undefined}
        data-outcome={terminal?.outcome}
      >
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
            trail.map((step, i) => (
              <span key={step.id} className="run-status-step-wrap">
                {i > 0 ? (
                  <span className="run-status-arrow" aria-hidden>
                    →
                  </span>
                ) : null}
                <span
                  className="run-status-step"
                  data-current={i === trail.length - 1 && ownsRun ? '1' : undefined}
                  title={step.label}
                >
                  {step.label}
                </span>
              </span>
            ))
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
