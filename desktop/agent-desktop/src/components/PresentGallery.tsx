/**
 * `ui::present` gallery for the desktop shell.
 *
 * The web agent draws this in the chat column; here it is a modal because the
 * shell already owns a single dialog layer (the same one `HitlDialog` uses).
 * The answer is the gallery's JSON sent through `POST /respond`, which the TUI
 * feed hands back as the tool result — no separate reply route.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { buildPresentAnswer, presentItemId, type PresentAction } from '../agent/present-answer'
import { buildPresentSrcdoc, type TuiPresentCardView } from '../agent/present-sandbox'
import { clearPendingHitl, type PendingHitl } from '../agent/hitl-store'
import { resolveTuiHostBase, tuiRespond } from '../agent/tui-host-api'

export function PresentGallery({ pending }: { pending: PendingHitl }) {
  const request = pending.present
  const mode = request?.mode ?? 'pick_one'
  const layout = request?.layout ?? 'nine'
  const allowSkip = request?.allowSkip === true
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [comment, setComment] = useState('')
  const [busy, setBusy] = useState(false)

  const items = useMemo<TuiPresentCardView[]>(() => {
    const base = resolveTuiHostBase()
    return (request?.items ?? []).map((item, index) => {
      const id = presentItemId(item, index)
      const embedSrc =
        item.kind === 'image'
          ? (item.dataUrl ??
            item.url ??
            (item.path
              ? `${base}/present/${encodeURIComponent(pending.id)}/${encodeURIComponent(id)}`
              : undefined))
          : undefined
      return { ...item, id, ...(embedSrc ? { embedSrc } : {}) }
    })
  }, [pending.id, request])

  // A new request is a new question even when the modal never unmounted.
  useEffect(() => {
    setSelected(mode === 'confirm' ? items.map((item) => item.id ?? '') : [])
    setComment('')
  }, [pending.id, mode, items])

  // The sandbox cannot touch this DOM, so selection comes back as a message.
  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      if (event.source !== frameRef.current?.contentWindow) return
      const data = event.data as { source?: unknown; type?: unknown; ids?: unknown } | null
      if (!data || data.source !== 'waw-present' || data.type !== 'selection') return
      if (!Array.isArray(data.ids)) return
      setSelected(data.ids.filter((id): id is string => typeof id === 'string'))
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])

  const srcdoc = useMemo(
    () =>
      buildPresentSrcdoc({
        mode,
        layout,
        items,
        ...(request?.css ? { css: request.css } : {}),
        ...(request?.html ? { html: request.html } : {}),
      }),
    [items, layout, mode, request?.css, request?.html],
  )

  if (!request) return null

  const commentTrimmed = comment.trim()
  const canSubmit = mode === 'confirm' || selected.length > 0 || commentTrimmed.length > 0

  const submit = async (action: PresentAction): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      const answer = buildPresentAnswer({ request, selected, comment, action })
      const ok = await tuiRespond(pending.id, answer, pending.sessionId)
      // The run is still parked until the host accepts the answer; closing the
      // gallery on a failed post would leave the question with no surface.
      if (!ok) return
      clearPendingHitl(pending.id)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-back hitl-back present-back" role="presentation">
      <div
        className="modal present-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="present-title"
      >
        <header className="present-head">
          <div className="present-head__copy">
            <p className="present-kicker">向你展示</p>
            <h2 id="present-title">{request.prompt || '请选择'}</h2>
            <p className="present-hint">
              {mode === 'pick_many'
                ? '可点选多项；都不合适可只写补充说明'
                : mode === 'confirm'
                  ? '确认已查看后继续，也可写下反馈'
                  : '点选一项后确认；都不合适可只写补充说明'}
            </p>
          </div>
          <span className="present-mode" data-mode={mode}>
            {mode === 'pick_many' ? '多选' : mode === 'confirm' ? '确认' : '单选'}
            {items.length > 0 ? ` · ${items.length} 项` : ''}
          </span>
        </header>
        <iframe
          ref={frameRef}
          className="present-frame"
          title={request.prompt || '画廊'}
          sandbox="allow-scripts"
          srcDoc={srcdoc}
        />
        <label className="present-comment">
          <span>补充说明（可选）</span>
          <textarea
            value={comment}
            onChange={(event) => setComment(event.target.value)}
            placeholder="例如：都不合适、用第二张、图里红框那块"
          />
        </label>
        <div className="modal-actions">
          {allowSkip ? (
            <button
              type="button"
              className="btn ghost"
              disabled={busy}
              onClick={() => void submit('skip')}
            >
              跳过
            </button>
          ) : null}
          <button
            type="button"
            className="btn solid"
            disabled={busy || !canSubmit}
            onClick={() => void submit(mode === 'confirm' ? 'ack' : 'select')}
          >
            {mode === 'confirm'
              ? '我看过了'
              : selected.length === 0 && commentTrimmed
                ? '提交反馈'
                : '确认选择'}
          </button>
        </div>
      </div>
    </div>
  )
}
