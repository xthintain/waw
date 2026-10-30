import { useState, useSyncExternalStore } from 'react'
import { tuiRespond } from '../agent/tui-bridge'
import { clearPendingHitl, getPendingHitl, subscribeHitl } from '../agent/hitl-store'
import { PresentGallery } from './PresentGallery'

export function HitlDialog() {
  const pending = useSyncExternalStore(subscribeHitl, getPendingHitl, getPendingHitl)
  const [answer, setAnswer] = useState('')
  const [busy, setBusy] = useState(false)

  if (!pending) return null
  // A gallery is answered by cards, not by typing a sentence.
  if (pending.present) return <PresentGallery pending={pending} />

  const submit = async () => {
    const text = (answer.trim() || pending.suggest || '').trim()
    if (!text || busy) return
    setBusy(true)
    try {
      const ok = await tuiRespond(pending.id, text, pending.sessionId)
      // Keep the dialog while the host has not accepted the answer.
      if (!ok) return
      clearPendingHitl(pending.id)
      setAnswer('')
    } finally {
      setBusy(false)
    }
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
        <p className="hitl-prompt">{pending.prompt}</p>
        <label>
          回答
          <input
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
            placeholder={pending.suggest || '输入回答…'}
            autoFocus
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) void submit()
            }}
          />
        </label>
        <div className="modal-actions">
          {pending.suggest ? (
            <button
              type="button"
              className="ghost"
              disabled={busy}
              onClick={() => {
                setAnswer(pending.suggest || '')
                void (async () => {
                  setBusy(true)
                  try {
                    const ok = await tuiRespond(
                      pending.id,
                      pending.suggest || '',
                      pending.sessionId,
                    )
                    if (!ok) return
                    clearPendingHitl(pending.id)
                    setAnswer('')
                  } finally {
                    setBusy(false)
                  }
                })()
              }}
            >
              采用建议
            </button>
          ) : null}
          <button type="button" disabled={busy} onClick={() => void submit()}>
            提交
          </button>
        </div>
      </div>
    </div>
  )
}
