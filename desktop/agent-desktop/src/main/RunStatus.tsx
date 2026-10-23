/**
 * Run status overview above the composer.
 * Shows a full trail of thinking / tool steps (not assistant body text).
 * Overflow scrolls horizontally (wheel → pan); no scrollbar chrome.
 */
import { useEffect, useLayoutEffect, useRef, useState, type WheelEvent } from 'react'
import { toolLabel } from '../fixtures'
import { UiSlot } from '../plugin/UiSlot'
import { useDesktop } from '../store'
import type { ToolCard } from '../types'

type TrailStep = {
  id: string
  label: string
}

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

export function RunStatus() {
  const { state, session } = useDesktop()
  const [trail, setTrail] = useState<TrailStep[]>([])
  const trailRef = useRef<HTMLDivElement>(null)
  const timeRef = useRef<HTMLSpanElement>(null)
  const wasRunning = useRef(false)
  const stepSeq = useRef(0)

  // Drive the clock via the DOM — React setState every 250ms was starved by
  // heavy transcript updates, so the label jumped 0.5s / 0.8s at a time.
  useEffect(() => {
    const startedAt = state.runStartedAt
    const el = timeRef.current
    if (startedAt == null || !el) {
      if (el) el.textContent = ''
      return
    }
    const tick = () => {
      el.textContent = formatDuration(Math.max(0, Date.now() - startedAt))
    }
    tick()
    if (!state.running) return
    const id = window.setInterval(tick, 100)
    return () => window.clearInterval(id)
  }, [state.running, state.runStartedAt])

  useEffect(() => {
    if (state.running && !wasRunning.current) {
      setTrail([])
      stepSeq.current = 0
    }
    wasRunning.current = state.running
  }, [state.running])

  useEffect(() => {
    if (!state.running && !state.runPhase) setTrail([])
  }, [state.running, state.runPhase])

  const lastAssistant = [...session.messages].reverse().find((m) => m.role === 'assistant')
  const tool = state.running && lastAssistant ? activeTool(lastAssistant.tools) : null

  useEffect(() => {
    if (!state.running) return
    let label: string | null = null
    if (tool) {
      label = stepFromTool(tool)
    } else if (state.runPhase) {
      label = stepFromPhase(state.runPhase)
    }
    if (!label) return
    setTrail((prev) => {
      const last = prev[prev.length - 1]
      if (last && last.label === label) return prev
      stepSeq.current += 1
      return [...prev, { id: `s${stepSeq.current}`, label }]
    })
  }, [state.running, state.runPhase, tool?.id, tool?.description, tool?.name])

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
  if (!state.running && !state.runPhase && trail.length === 0)
    return <UiSlot id="chat.run-status" />

  return (
    <UiSlot id="chat.run-status">
      <div
        className="run-status"
        role="status"
        aria-live="polite"
        data-tool={tool ? '1' : undefined}
      >
        {state.running ? <i className="run-status-spin" aria-hidden /> : null}
        <div className="run-status-trail" ref={trailRef} onWheel={onTrailWheel}>
          {trail.length === 0 ? (
            <span className="run-status-label">
              {state.running
                ? isBodyPhase(state.runPhase)
                  ? '运行中'
                  : state.runPhase || '运行中'
                : state.runPhase || '已完成'}
            </span>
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
                  data-current={i === trail.length - 1 && state.running ? '1' : undefined}
                  title={step.label}
                >
                  {step.label}
                </span>
              </span>
            ))
          )}
        </div>
        {state.runStartedAt != null ? <span className="run-status-time" ref={timeRef} /> : null}
      </div>
    </UiSlot>
  )
}
