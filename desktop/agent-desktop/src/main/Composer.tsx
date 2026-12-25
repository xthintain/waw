import { memo, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  getHolographicUi,
  getHolographicUiVersion,
  subscribeHolographicUi,
  togglePopover,
} from '../agent/holographic-ui-store'
import { detectActiveTrigger } from '../slash/parse'
import { takePickedFiles } from '../lib/picked-files'
import { UiSlot } from '../plugin/UiSlot'
import { sessionOwnsRun, useDesktop } from '../store'
import { AttachmentChips } from './AttachmentChips'
import { ContextCompactingStrip } from './ContextCompactingStrip'
import { ModelPicker } from './ModelPicker'
import { ReasoningPicker } from './ReasoningPicker'
import { SlashSuggest } from './SlashSuggest'

/**
 * Uncontrolled textarea + IME guards.
 * Controlled `value={…}` re-applied on every DesktopProvider render (SSE/tools)
 * fights the IME candidate window (虚化闪烁). Dom owns the string while typing;
 * we only read it on send / blur / compositionend.
 */
export const Composer = memo(function Composer({
  showPickers = false,
}: {
  showPickers?: boolean
} = {}) {
  const {
    state,
    session,
    dispatch,
    send,
    queue,
    sendParallel,
    cancel,
    attachFile,
    detachAttachment,
  } = useDesktop()
  const inlinePicker = state.mode === 'standard' || Boolean(showPickers)
  useSyncExternalStore(subscribeHolographicUi, getHolographicUiVersion, getHolographicUiVersion)
  const capabilitiesOpen = getHolographicUi().activePopover === 'capabilities'
  const taRef = useRef<HTMLTextAreaElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const composingRef = useRef(false)
  const sessionIdRef = useRef(session.id)
  const [cursor, setCursor] = useState(0)
  const [suggestText, setSuggestText] = useState(session.draft)
  const [uploading, setUploading] = useState(0)
  const [attachError, setAttachError] = useState<string | null>(null)
  const [parallelError, setParallelError] = useState<string | null>(null)
  const [, setImeEpoch] = useState(0)
  // Staged per conversation, like the draft: switching chats must not carry
  // one conversation's uploads into another's composer.
  const staged = state.attachmentsBySession[session.id] ?? []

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

  const uploadFiles = useCallback(
    async (files: FileList | File[]) => {
      const list = Array.from(files)
      if (list.length === 0) return
      setAttachError(null)
      setUploading((n) => n + list.length)
      for (const file of list) {
        const result = await attachFile(file)
        if (!result.ok) setAttachError(result.message ?? `「${file.name}」上传失败`)
        setUploading((n) => n - 1)
      }
    },
    [attachFile],
  )

  // Only THIS conversation's own run or explicit blocking compaction locks input.
  const ownsRun = sessionOwnsRun(state, session.id)
  const stats = state.contextBySession[session.id]
  const compactBlocking = Boolean(
    stats?.blocking || stats?.compressing || stats?.phase === 'compacting',
  )
  // `/btw` opens a temporary conversation of its own, so a running main turn
  // must not swallow it: it is the one line that bypasses the busy controls.
  const isBtwText = (text: string) => /^\/btw(?:\s|$)/i.test(text.trim())
  const doSend = () => {
    if (composingRef.current || uploading > 0 || compactBlocking) return
    const next = read()
    if (!next.trim()) return
    if (ownsRun && !isBtwText(next)) return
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

  const clearComposer = () => {
    flush('')
    if (taRef.current) {
      taRef.current.value = ''
      setSuggestText('')
      setCursor(0)
      fitTextarea()
    }
  }

  /** The run owns the host slot: this text waits for it (排队). */
  const doQueue = () => {
    if (composingRef.current || uploading > 0 || compactBlocking) return
    const next = read()
    if (!next.trim()) return
    // `/btw` never waits behind the run — that is what makes it an aside.
    if (isBtwText(next)) {
      clearComposer()
      send(next)
      return
    }
    clearComposer()
    queue(next)
  }

  /** The run owns the host slot: this text runs in its own child (并行). */
  const doParallel = async () => {
    if (composingRef.current || uploading > 0 || compactBlocking) return
    const next = read()
    if (!next.trim()) return
    // A typed `/btw` already says which kind of child it wants.
    if (isBtwText(next)) {
      clearComposer()
      send(next)
      return
    }
    if (staged.length > 0) {
      setParallelError('并行任务暂不支持附件：请先移除附件，或用「排队」发送')
      return
    }
    setParallelError(null)
    const result = await sendParallel(next)
    if (!result.ok) {
      setParallelError(result.message ?? '并行任务启动失败')
      return
    }
    clearComposer()
  }

  const trigger = composingRef.current ? null : detectActiveTrigger(suggestText, cursor)
  // Only the conversation that owns a run renders the stop control, and it
  // names itself when stopping — another chat's turn must never be the target.

  return (
    <UiSlot id="chat.composer">
      <form
        className="composer"
        onSubmit={(event) => {
          event.preventDefault()
          doSend()
        }}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes('Files')) event.preventDefault()
        }}
        onDrop={(event) => {
          const files = event.dataTransfer.files
          if (!files || files.length === 0) return
          event.preventDefault()
          void uploadFiles(files)
        }}
      >
        <input
          ref={fileRef}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            // Copy first, then reset: `files` is live and `value = ''` empties it.
            const files = takePickedFiles(event.currentTarget)
            if (files.length > 0) void uploadFiles(files)
          }}
        />
        <ContextCompactingStrip />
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
            {staged.length > 0 || uploading > 0 ? (
              <div className="ask-files">
                <AttachmentChips items={staged} onRemove={detachAttachment} />
                {uploading > 0 ? (
                  <span className="ask-uploading" role="status">
                    上传中…
                  </span>
                ) : null}
              </div>
            ) : null}
            {attachError ? (
              <p className="ask-attach-error" role="alert">
                {attachError}
              </p>
            ) : null}
            {parallelError ? (
              <p className="ask-attach-error" role="alert">
                {parallelError}
              </p>
            ) : null}
            <div className="ask" data-compacting={compactBlocking ? 'true' : undefined}>
              <button
                type="button"
                className="attach"
                aria-label="添加附件"
                title={
                  compactBlocking
                    ? '上下文压缩中，暂不可上传附件'
                    : '添加附件（也可粘贴或拖入文件）'
                }
                disabled={ownsRun || compactBlocking}
                onClick={() => fileRef.current?.click()}
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  aria-hidden
                >
                  <path d="M21 12.5 12.9 20.6a5 5 0 0 1-7.1-7.1l8.1-8.1a3.4 3.4 0 0 1 4.8 4.8l-8 8a1.8 1.8 0 0 1-2.6-2.6l7.2-7.2" />
                </svg>
              </button>
              <button
                type="button"
                className={`composer-cap-btn${capabilitiesOpen ? ' is-open' : ''}`}
                aria-label="能力、工具与工作流"
                aria-haspopup="dialog"
                aria-expanded={capabilitiesOpen}
                title="能力、工具与工作流"
                onClick={() => togglePopover('capabilities')}
              >
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <rect x="2" y="2" width="5" height="5" rx="1.2" />
                  <rect x="9" y="2" width="5" height="5" rx="1.2" />
                  <rect x="2" y="9" width="5" height="5" rx="1.2" />
                  <path d="M11.5 9.2v4.6M9.2 11.5h4.6" />
                </svg>
              </button>
              <textarea
                ref={taRef}
                defaultValue={session.draft}
                rows={1}
                placeholder={
                  compactBlocking
                    ? '正在压缩上下文，完成后自动继续…'
                    : inlinePicker
                      ? '接着改，或 /new /compact /help…'
                      : '接着改，或输入 / 命令…'
                }
                disabled={compactBlocking}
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
                onPaste={(event) => {
                  const files = event.clipboardData.files
                  if (!files || files.length === 0) return
                  event.preventDefault()
                  void uploadFiles(files)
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
              {ownsRun ? (
                <>
                  <div className="busy-choice" role="group" aria-label="当前任务进行中">
                    <button
                      type="button"
                      className="busy-choice-btn"
                      aria-label="排队"
                      disabled={compactBlocking}
                      onClick={doQueue}
                    >
                      排队
                    </button>
                    <button
                      type="button"
                      className="busy-choice-btn"
                      aria-label="并行"
                      disabled={compactBlocking}
                      onClick={() => void doParallel()}
                    >
                      并行
                    </button>
                  </div>
                  <button
                    className="send is-stop"
                    type="button"
                    aria-label="停止"
                    onClick={() => cancel(session.id)}
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden>
                      <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" />
                    </svg>
                  </button>
                </>
              ) : (
                <button
                  className="send"
                  type="submit"
                  aria-label="发送"
                  disabled={uploading > 0 || compactBlocking}
                  title={
                    compactBlocking
                      ? '上下文压缩中，完成后自动恢复输入'
                      : uploading > 0
                        ? '附件上传中，完成后再发送'
                        : undefined
                  }
                >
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
