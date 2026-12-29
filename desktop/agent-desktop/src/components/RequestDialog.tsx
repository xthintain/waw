import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { getDialogRequest, resolveDialog, subscribeDialogRequests } from '../lib/dialog-request'

/**
 * Draws whatever `confirmRequest` / `promptRequest` queued. Mounted once, above
 * the shell's own modals (see `Dialogs`), so a delete confirmation opened from
 * inside Settings still lands on top of the settings sheet.
 */
export function RequestDialog() {
  const request = useSyncExternalStore(subscribeDialogRequests, getDialogRequest, getDialogRequest)
  const [draft, setDraft] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const confirmRef = useRef<HTMLButtonElement>(null)
  const confirmedFor = useRef(-1)

  useEffect(() => {
    if (!request) return
    setDraft(request.kind === 'prompt' ? request.value : '')
    // Focus the field for a prompt; for a destructive confirm keep the focus on
    // Cancel so Enter cannot delete by reflex.
    if (request.kind === 'prompt') inputRef.current?.focus()
    else if (request.danger) cancelRef.current?.focus()
    else confirmRef.current?.focus()
    // Only when the visible request changes, not on every draft keystroke.
  }, [request?.id])

  useEffect(() => {
    if (!request) return
    const onKey = (event: KeyboardEvent) => {
      // The shell closes underlying dialogs/palettes on Escape; this dialog
      // owns the key while it is open regardless of where focus sits.
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        resolveDialog(null)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [request?.id])

  if (!request) return null

  const cancel = () => resolveDialog(null)
  const confirm = () => {
    if (confirmedFor.current === request.id) return
    confirmedFor.current = request.id
    resolveDialog(request.kind === 'prompt' ? draft : true)
  }

  return (
    <div className="modal-back request-back" role="presentation" onMouseDown={cancel}>
      <div
        className="modal request-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="request-dialog-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <h2 id="request-dialog-title">{request.title}</h2>
        {request.body ? <p className="request-body">{request.body}</p> : null}
        {request.kind === 'prompt' ? (
          <input
            ref={inputRef}
            value={draft}
            placeholder={request.placeholder}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && draft.trim()) confirm()
            }}
          />
        ) : null}
        <div className="modal-actions">
          <button ref={cancelRef} type="button" className="btn" onClick={cancel}>
            {request.cancelLabel}
          </button>
          <button
            ref={confirmRef}
            type="button"
            className={
              request.kind === 'confirm' && request.danger ? 'btn solid danger' : 'btn solid'
            }
            disabled={request.kind === 'prompt' && !draft.trim()}
            onClick={confirm}
          >
            {request.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
