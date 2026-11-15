import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { tuiRespond } from '../agent/tui-host-api'
import { clearPendingHitl, getPendingHitl, subscribeHitl } from '../agent/hitl-store'
import { MarkdownBody } from '../main/MarkdownBody'
import { PresentGallery } from './PresentGallery'

/**
 * ask_human / approval dialog.
 *
 * The question is read as body text (Markdown), not as a raw `<p>`: the model
 * writes decisions with lists and emphasis. When the model offers options they
 * are selectable rows, and “Other / 自定义” is ALWAYS present — the option list
 * frames the decision, it must not trap the user inside the model's framing.
 */
export function HitlDialog() {
  const pending = useSyncExternalStore(subscribeHitl, getPendingHitl, getPendingHitl)
  const [answer, setAnswer] = useState('')
  const [choice, setChoice] = useState<number | null>(null)
  const [other, setOther] = useState(false)
  const [busy, setBusy] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  const options = pending?.options ?? []
  const pendingId = pending?.id ?? null

  // The next question reuses this component: never carry the previous answer
  // or selection into it.
  useEffect(() => {
    setAnswer('')
    setChoice(null)
    setOther(options.length === 0)
    setBusy(false)
  }, [pendingId, options.length])

  if (!pending) return null
  // A gallery is answered by cards, not by typing a sentence.
  if (pending.present) return <PresentGallery pending={pending} />

  const chosen = choice != null ? options[choice] : undefined
  const text = (other || options.length === 0 ? answer.trim() : (chosen?.value ?? '')).trim()
  const canSubmit = Boolean(text) && !busy

  const send = async (value: string) => {
    if (!value || busy) return
    setBusy(true)
    try {
      const ok = await tuiRespond(pending.id, value, pending.sessionId)
      // Keep the dialog while the host has not accepted the answer.
      if (!ok) return
      clearPendingHitl(pending.id)
      setAnswer('')
      setChoice(null)
      setOther(options.length === 0)
    } finally {
      setBusy(false)
    }
  }

  const pickOther = () => {
    setOther(true)
    setChoice(null)
    // Let the click land before moving focus, or the browser keeps it on the
    // option button and the user starts typing into nothing.
    window.setTimeout(() => inputRef.current?.focus(), 0)
  }

  return (
    <div className="modal-back hitl-back" role="presentation">
      <div
        className="modal hitl-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="hitl-title"
      >
        <h2 id="hitl-title">需要确认</h2>
        <div className="hitl-prompt markdown-body">
          <MarkdownBody text={pending.prompt} />
        </div>

        {options.length > 0 ? (
          <div className="hitl-options" role="radiogroup" aria-label="可选项">
            {options.map((option, index) => (
              <button
                key={`${option.value}-${index}`}
                type="button"
                role="radio"
                aria-checked={!other && choice === index}
                className="hitl-option"
                data-selected={!other && choice === index ? '1' : undefined}
                disabled={busy}
                onClick={() => {
                  setChoice(index)
                  setOther(false)
                }}
              >
                <span className="hitl-option-mark" aria-hidden>
                  {!other && choice === index ? '●' : '○'}
                </span>
                <span className="hitl-option-main">
                  <span className="hitl-option-label">{option.label}</span>
                  {option.description ? (
                    <span className="hitl-option-desc">{option.description}</span>
                  ) : null}
                </span>
              </button>
            ))}
            <button
              type="button"
              role="radio"
              aria-checked={other}
              className="hitl-option"
              data-selected={other ? '1' : undefined}
              disabled={busy}
              onClick={pickOther}
            >
              <span className="hitl-option-mark" aria-hidden>
                {other ? '●' : '○'}
              </span>
              <span className="hitl-option-main">
                <span className="hitl-option-label">其他 / 自定义</span>
                <span className="hitl-option-desc">选项都不合适时，自己写下回答</span>
              </span>
            </button>
          </div>
        ) : null}

        {other || options.length === 0 ? (
          <input
            ref={inputRef}
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
            placeholder={pending.suggest || '输入回答…'}
            autoFocus={options.length === 0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) void send(text)
            }}
          />
        ) : null}

        <div className="modal-actions">
          {pending.suggest && options.length === 0 ? (
            <button
              type="button"
              className="ghost"
              disabled={busy}
              onClick={() => {
                setAnswer(pending.suggest || '')
                void send(pending.suggest || '')
              }}
            >
              采用建议
            </button>
          ) : null}
          <button type="button" disabled={!canSubmit} onClick={() => void send(text)}>
            提交
          </button>
        </div>
      </div>
    </div>
  )
}
