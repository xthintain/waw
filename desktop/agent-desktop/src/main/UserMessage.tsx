import { useEffect, useRef, useState } from 'react'
import { previewUserText } from '../lib/user-text'

type Props = {
  text: string
  /** True when the conversation is paused/idle and the bubble can be edited inline. */
  editable?: boolean
  /** True when historical attachments lack an id and cannot be resent on edit. */
  droppedHistoryAttachments?: boolean
  onEditSubmit?: (nextText: string) => void
}

/**
 * A user turn is usually a line or two, but slash expansions and pasted logs
 * can be enormous. The transcript keeps the first 200 characters and offers
 * the rest on demand; the model always receives the full text.
 *
 * When paused (`editable`), hovering/focusing reveals a quiet inline edit
 * button that turns the bubble into an editable textarea with Ctrl/Cmd+Enter
 * to save and resend.
 */
export function UserMessage({
  text,
  editable = false,
  droppedHistoryAttachments = false,
  onEditSubmit,
}: Props) {
  const [expanded, setExpanded] = useState(false)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(text)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const restoreFocusRef = useRef(false)

  useEffect(() => {
    if (!editing) {
      if (restoreFocusRef.current) {
        restoreFocusRef.current = false
        triggerRef.current?.focus()
      }
      return
    }
    const el = inputRef.current
    if (!el) return
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 260)}px`
  }, [editing])

  useEffect(() => {
    if (!editable && editing) setEditing(false)
  }, [editable, editing])

  const cancel = (restoreFocus = false) => {
    restoreFocusRef.current = restoreFocus
    setDraft(text)
    setEditing(false)
  }

  const submit = () => {
    const next = draft.trim()
    if (!next) return
    restoreFocusRef.current = false
    setEditing(false)
    if (next === text.trim() && !onEditSubmit) return
    onEditSubmit?.(next)
  }

  if (editing) {
    return (
      <div
        className="user-edit-box"
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            cancel(true)
          }
        }}
      >
        <textarea
          ref={inputRef}
          className="user-edit-input"
          value={draft}
          rows={1}
          aria-label="编辑消息内容"
          onChange={(event) => {
            setDraft(event.target.value)
            event.target.style.height = 'auto'
            event.target.style.height = `${Math.min(event.target.scrollHeight, 260)}px`
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return
            if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
              event.preventDefault()
              event.stopPropagation()
              submit()
            }
          }}
        />
        {droppedHistoryAttachments ? (
          <div className="user-edit-hint" role="note">
            历史附件无法随编辑重发，重发后将仅保留文本
          </div>
        ) : null}
        <div className="user-edit-actions">
          <span className="user-edit-hint">Ctrl+Enter 重发 · Esc 取消</span>
          <button type="button" className="user-edit-btn secondary" onClick={() => cancel(true)}>
            取消
          </button>
          <button
            type="button"
            className="user-edit-btn primary"
            disabled={!draft.trim()}
            onClick={submit}
          >
            保存并重发
          </button>
        </div>
      </div>
    )
  }

  const preview = previewUserText(text)
  const shown = expanded || !preview.clipped ? text : preview.text
  return (
    <>
      <div className="user-bubble-row">
        {editable && onEditSubmit ? (
          <button
            ref={triggerRef}
            type="button"
            className="user-edit-trigger"
            aria-label="编辑消息"
            title="编辑并重发"
            onClick={() => {
              setDraft(text)
              setEditing(true)
            }}
          >
            <svg
              viewBox="0 0 16 16"
              width="12"
              height="12"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M11.6 2.4a1.4 1.4 0 0 1 2 2L5.2 12.8l-3 .7.7-3Z" />
            </svg>
          </button>
        ) : null}
        <p className="user">{shown}</p>
      </div>
      {preview.clipped ? (
        <button
          type="button"
          className="user-more"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? '收起' : `展开全文（${preview.total} 字）`}
        </button>
      ) : null}
    </>
  )
}
