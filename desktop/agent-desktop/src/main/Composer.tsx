import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { detectActiveTrigger } from '../slash/parse'
import { useDesktop } from '../store'
import { ModelPicker } from './ModelPicker'
import { SlashSuggest } from './SlashSuggest'

/**
 * Uncontrolled textarea + IME guards.
 * Controlled `value={…}` re-applied on every DesktopProvider render (SSE/tools)
 * fights the IME candidate window (虚化闪烁). Dom owns the string while typing;
 * we only read it on send / blur / compositionend.
 */
export const Composer = memo(function Composer() {
  const { state, session, dispatch, send } = useDesktop()
  const inlinePicker = state.mode === 'standard'
  const taRef = useRef<HTMLTextAreaElement>(null)
  const composingRef = useRef(false)
  const sessionIdRef = useRef(session.id)
  const [cursor, setCursor] = useState(0)
  const [suggestText, setSuggestText] = useState(session.draft)
  const [, setImeEpoch] = useState(0)

  const syncSuggestFromDom = () => {
    const el = taRef.current
    if (!el || composingRef.current) return
    setSuggestText(el.value)
    setCursor(el.selectionStart)
  }

  useEffect(() => {
    const el = taRef.current
    if (!el) return
    if (sessionIdRef.current !== session.id) {
      sessionIdRef.current = session.id
      el.value = session.draft
      setSuggestText(session.draft)
      setCursor(session.draft.length)
      return
    }
    if (!composingRef.current && session.draft === '' && el.value !== '') {
      el.value = ''
      setSuggestText('')
      setCursor(0)
    }
  }, [session.id, session.draft])

  const flush = useCallback(
    (value: string) => {
      dispatch({ type: 'draft', sessionId: session.id, draft: value })
    },
    [dispatch, session.id],
  )

  const read = () => taRef.current?.value ?? ''

  const doSend = () => {
    if (composingRef.current || state.running) return
    const next = read()
    if (!next.trim()) return
    flush(next)
    // Clear DOM immediately; store draft='' arrives async and must not fight IME.
    if (taRef.current) {
      taRef.current.value = ''
      setSuggestText('')
      setCursor(0)
    }
    send(next)
  }

  const trigger = composingRef.current ? null : detectActiveTrigger(suggestText, cursor)

  return (
    <form
      className="composer"
      onSubmit={(event) => {
        event.preventDefault()
        doSend()
      }}
    >
      <div className="ask-wrap">
        <SlashSuggest
          trigger={trigger}
          onPick={(insert) => {
            const el = taRef.current
            if (!el) return
            const start = trigger?.start ?? el.selectionStart
            const end = el.selectionStart
            const before = el.value.slice(0, start)
            const after = el.value.slice(end)
            const next = `${before}${insert}${after}`
            el.value = next
            const caret = before.length + insert.length
            el.setSelectionRange(caret, caret)
            setSuggestText(next)
            setCursor(caret)
            flush(next)
            el.focus()
          }}
        />
        <div className="ask">
          <textarea
            ref={taRef}
            defaultValue={session.draft}
            rows={1}
            placeholder="接着改，或 /new /compact /help…"
            aria-label="消息"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            onChange={() => {
              syncSuggestFromDom()
            }}
            onSelect={(event) => setCursor(event.currentTarget.selectionStart)}
            onCompositionStart={() => {
              composingRef.current = true
              setImeEpoch((n) => n + 1)
            }}
            onCompositionEnd={(event) => {
              composingRef.current = false
              const value = event.currentTarget.value
              setSuggestText(value)
              setCursor(event.currentTarget.selectionStart)
              flush(value)
              setImeEpoch((n) => n + 1)
            }}
            onBlur={() => {
              if (!composingRef.current) flush(read())
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                doSend()
              }
            }}
          />
          {inlinePicker ? <ModelPicker /> : null}
          <button className="send" type="submit" aria-label="发送" disabled={state.running}>
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
            >
              <path d="M12 19V5M6 11l6-6 6 6" />
            </svg>
          </button>
        </div>
      </div>
    </form>
  )
})
