import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { detectActiveTrigger } from '../slash/parse'
import { UiSlot } from '../plugin/UiSlot'
import { useDesktop } from '../store'
import { ModelPicker } from './ModelPicker'
import { ReasoningPicker } from './ReasoningPicker'
import { SlashSuggest } from './SlashSuggest'

/**
 * Uncontrolled textarea + IME guards.
 * Controlled `value={…}` re-applied on every DesktopProvider render (SSE/tools)
 * fights the IME candidate window (虚化闪烁). Dom owns the string while typing;
 * we only read it on send / blur / compositionend.
 */
export const Composer = memo(function Composer() {
  const { state, session, dispatch, send, cancel } = useDesktop()
  const inlinePicker = state.mode === 'standard'
  const taRef = useRef<HTMLTextAreaElement>(null)
  const composingRef = useRef(false)
  const sessionIdRef = useRef(session.id)
  const [cursor, setCursor] = useState(0)
  const [suggestText, setSuggestText] = useState(session.draft)
  const [, setImeEpoch] = useState(0)

  const fitTextarea = () => {
    const el = taRef.current
    if (!el) return
    el.style.height = 'auto'
    const next = Math.min(el.scrollHeight, 120)
    el.style.height = `${next}px`
    el.style.overflowY = el.scrollHeight > 120 ? 'auto' : 'hidden'
  }

  const syncSuggestFromDom = () => {
    const el = taRef.current
    if (!el || composingRef.current) return
    setSuggestText(el.value)
    setCursor(el.selectionStart)
    fitTextarea()
  }

  useEffect(() => {
    fitTextarea()
  }, [])

  useEffect(() => {
    const el = taRef.current
    if (!el) return
    if (sessionIdRef.current !== session.id) {
      sessionIdRef.current = session.id
      el.value = session.draft
      setSuggestText(session.draft)
      setCursor(session.draft.length)
      fitTextarea()
      return
    }
    if (!composingRef.current && session.draft === '' && el.value !== '') {
      el.value = ''
      setSuggestText('')
      setCursor(0)
      fitTextarea()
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
      fitTextarea()
    }
    send(next)
  }

  const trigger = composingRef.current ? null : detectActiveTrigger(suggestText, cursor)

  return (
    <UiSlot id="chat.composer">
      <form
        className="composer"
        onSubmit={(event) => {
          event.preventDefault()
          doSend()
        }}
      >
        <UiSlot id="chat.composer.ask">
          <div className="ask-wrap">
            <UiSlot id="chat.slash-suggest">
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
            </UiSlot>
            <div className="ask">
              <textarea
                ref={taRef}
                defaultValue={session.draft}
                rows={1}
                placeholder={
                  inlinePicker ? '接着改，或 /new /compact /help…' : '接着改，或输入 / 命令…'
                }
                aria-label="消息"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                onChange={() => {
                  syncSuggestFromDom()
                }}
                onSelect={(event) => {
                  // Caret moves on every preedit update. setState here re-renders the
                  // textarea and WebKit re-reports the cursor rect, so fcitx hides
                  // and shows the candidate popup again.
                  if (composingRef.current) return
                  setCursor(event.currentTarget.selectionStart)
                }}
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
              {inlinePicker ? (
                <UiSlot id="chat.composer.pickers">
                  <>
                    <UiSlot id="chat.reasoning-picker">
                      <ReasoningPicker />
                    </UiSlot>
                    <UiSlot id="chat.model-picker">
                      <ModelPicker />
                    </UiSlot>
                  </>
                </UiSlot>
              ) : null}
              {state.running ? (
                <button className="send is-stop" type="button" aria-label="停止" onClick={cancel}>
                  <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden>
                    <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" />
                  </svg>
                </button>
              ) : (
                <button className="send" type="submit" aria-label="发送">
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
              )}
            </div>
          </div>
        </UiSlot>
      </form>
    </UiSlot>
  )
})
