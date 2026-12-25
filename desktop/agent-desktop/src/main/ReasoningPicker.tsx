import { useEffect, useMemo, useRef, useState } from 'react'
import { subscribeTuiHost } from '../agent/tui-host-api'
import { syncActiveReasoningToHost } from '../agent/tui-llm-sync'
import { Icon } from '../components/ui/Icon'
import {
  REASONING_EFFORT_LABELS,
  REASONING_EFFORTS,
  reasoningEffortLabel,
  toReasoningEffort,
} from '../llm/reasoning'
import { getSessionReasoning, setSessionReasoning } from '../llm/session-reasoning'
import { useLlmHub } from '../llm/store'
import type { ReasoningEffort } from '../llm/types'
import { getAppSettings, subscribeAppSettings } from '../settings/app-settings'
import { sessionOwnsRun, anotherSessionRunning, useDesktop } from '../store'
import { requestModelDialogTab } from './ModelPicker'

/** Prefer the active model's configured efforts; fall back to the full set. */
function optionsForModel(supported: ReasoningEffort[] | undefined): ReasoningEffort[] {
  if (!supported?.length) return [...REASONING_EFFORTS]
  const allowed = new Set(supported)
  const ordered = REASONING_EFFORTS.filter((level) => allowed.has(level))
  for (const level of supported) {
    if (!ordered.includes(level) && (REASONING_EFFORTS as readonly string[]).includes(level)) {
      ordered.push(level)
    }
  }
  return ordered.length > 0 ? ordered : [...REASONING_EFFORTS]
}

export function ReasoningPicker() {
  const { state, session, dispatch } = useDesktop()
  const hub = useLlmHub()
  const [open, setOpen] = useState(false)
  // The tier THIS conversation intends. The host holds one effort for the whole
  // process, so showing its live value would leak the last chat's choice in.
  const [effort, setEffort] = useState<ReasoningEffort>(
    () => getSessionReasoning(session.id) ?? toReasoningEffort(getAppSettings().reasoning),
  )
  const rootRef = useRef<HTMLDivElement>(null)
  const ownsRun = sessionOwnsRun(state, session.id)
  const sessionIdRef = useRef(session.id)
  sessionIdRef.current = session.id
  const ownsRunRef = useRef(ownsRun)
  ownsRunRef.current = ownsRun

  // Bound model first: the hub pointer may already belong to another chat.
  const active =
    hub.models.find((item) => item.id === session.modelId) ??
    hub.models.find((item) => item.id === hub.activeModelId) ??
    null
  const options = useMemo(
    () => optionsForModel(active?.supportedReasoningEfforts),
    [active?.supportedReasoningEfforts],
  )

  // Switching conversations swaps in that conversation's intent.
  useEffect(() => {
    setEffort(getSessionReasoning(session.id) ?? toReasoningEffort(getAppSettings().reasoning))
  }, [session.id])

  // A default change only applies to conversations that never picked a tier.
  useEffect(() => {
    return subscribeAppSettings(() => {
      if (getSessionReasoning(sessionIdRef.current)) return
      setEffort(toReasoningEffort(getAppSettings().reasoning))
    })
  }, [])

  useEffect(() => {
    return subscribeTuiHost({
      onEvent: (event) => {
        // Ignore a background run's effort: it belongs to another conversation.
        if (event.type !== 'metrics' || !ownsRunRef.current) return
        const next = event.metrics.reasoning
        if (typeof next === 'string') setEffort(toReasoningEffort(next))
      },
    })
  }, [])

  useEffect(() => {
    if (!open) return
    const onPointer = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // Esc belongs to the open menu: it must not also reach the shell, where
      // it would interrupt the run behind it.
      event.stopPropagation()
      setOpen(false)
    }
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  // Keep selection inside the active model's supported set.
  useEffect(() => {
    if (options.includes(effort)) return
    const fallback = options.includes('medium') ? 'medium' : (options[0] ?? 'off')
    setEffort(fallback)
  }, [options, effort])

  const pick = (next: ReasoningEffort) => {
    setSessionReasoning(session.id, next)
    setEffort(next)
    setOpen(false)
    // Don't retarget a run another conversation owns — that would change its
    // effort mid-flight. The switch effect re-asserts this value later.
    if (!anotherSessionRunning(state, session.id)) void syncActiveReasoningToHost(next, session.id)
  }

  // A model with reasoning switched off used to disable the trigger, so a click
  // did nothing at all — the one place the user looks first gave no answer and
  // no route to the switch. Open the menu instead and say where the switch is.
  const reasoningOff = active != null && active.reasoningEnabled === false

  return (
    <div className="reasoning-picker" ref={rootRef}>
      <button
        type="button"
        className="reasoning-picker-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="推理强度"
        title={
          reasoningOff
            ? '当前模型未开启推理 · 点开查看如何开启'
            : `推理强度 · ${REASONING_EFFORT_LABELS[effort]}`
        }
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="reasoning-picker-label" aria-hidden>
          <Icon name="gauge" size={12} />
        </span>
        <span className="reasoning-picker-value">{REASONING_EFFORT_LABELS[effort]}</span>
        <span className="model-picker-chevron" data-open={open ? '1' : '0'}>
          ▾
        </span>
      </button>

      {open ? (
        <div
          className="reasoning-picker-menu"
          role={reasoningOff ? 'dialog' : 'listbox'}
          aria-label="推理强度"
        >
          {reasoningOff ? (
            <div className="reasoning-picker-note">
              <span>当前模型未开启推理，暂无可选强度。</span>
              <button
                type="button"
                className="reasoning-picker-enable"
                onClick={() => {
                  setOpen(false)
                  requestModelDialogTab('manage')
                  dispatch({ type: 'dialog', dialog: 'model' })
                }}
              >
                在模型设置中开启
              </button>
            </div>
          ) : null}
          {reasoningOff
            ? null
            : options.map((level) => (
                <button
                  key={level}
                  type="button"
                  role="option"
                  aria-selected={effort === level}
                  className={
                    effort === level ? 'reasoning-picker-option on' : 'reasoning-picker-option'
                  }
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => pick(level)}
                >
                  {reasoningEffortLabel(level)}
                </button>
              ))}
        </div>
      ) : null}
    </div>
  )
}
