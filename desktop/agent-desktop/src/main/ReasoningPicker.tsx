import { useEffect, useMemo, useRef, useState } from 'react'
import { subscribeTuiHost, tuiFetchLlm, tuiSetReasoning } from '../agent/tui-bridge'
import {
  REASONING_EFFORT_LABELS,
  REASONING_EFFORTS,
  reasoningEffortLabel,
  toReasoningEffort,
} from '../llm/reasoning'
import { useLlmHub } from '../llm/store'
import type { ReasoningEffort } from '../llm/types'
import { getAppSettings, patchAppSettings, subscribeAppSettings } from '../settings/app-settings'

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
  const hub = useLlmHub()
  const [open, setOpen] = useState(false)
  const [effort, setEffort] = useState<ReasoningEffort>(() =>
    toReasoningEffort(getAppSettings().reasoning),
  )
  const rootRef = useRef<HTMLDivElement>(null)

  const active = hub.models.find((item) => item.id === hub.activeModelId) ?? null
  const options = useMemo(
    () => optionsForModel(active?.supportedReasoningEfforts),
    [active?.supportedReasoningEfforts],
  )

  useEffect(() => {
    void tuiFetchLlm().then((snap) => {
      if (snap?.reasoning) setEffort(toReasoningEffort(snap.reasoning))
    })
    return subscribeAppSettings(() => {
      setEffort(toReasoningEffort(getAppSettings().reasoning))
    })
  }, [])

  useEffect(() => {
    return subscribeTuiHost({
      onEvent: (event) => {
        if (event.type !== 'metrics') return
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
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  // Keep selection inside the active model's supported set.
  useEffect(() => {
    if (options.includes(effort)) return
    const fallback = options.includes('medium') ? 'medium' : (options[0] ?? 'off')
    setEffort(fallback)
  }, [options, effort])

  const pick = (next: ReasoningEffort) => {
    setEffort(next)
    setOpen(false)
    patchAppSettings({ reasoning: next })
    void tuiSetReasoning(next)
  }

  const disabled = active != null && active.reasoningEnabled === false

  return (
    <div className="reasoning-picker" ref={rootRef}>
      <button
        type="button"
        className="reasoning-picker-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="推理强度"
        title={disabled ? '当前模型已关闭推理' : `推理强度 · ${REASONING_EFFORT_LABELS[effort]}`}
        disabled={disabled}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="reasoning-picker-label">推理</span>
        <span className="reasoning-picker-value">{REASONING_EFFORT_LABELS[effort]}</span>
        <span className="model-picker-chevron" data-open={open ? '1' : '0'}>
          ▾
        </span>
      </button>

      {open ? (
        <div className="reasoning-picker-menu" role="listbox" aria-label="推理强度">
          {options.map((level) => (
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
