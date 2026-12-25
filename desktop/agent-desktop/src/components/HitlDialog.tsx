import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { tuiRespond } from '../agent/tui-host-api'
import { clearPendingHitl, getPendingHitl, subscribeHitl } from '../agent/hitl-store'
import { buildHitlView } from '../lib/hitl-confirm'
import { MarkdownBody } from '../main/MarkdownBody'
import { PresentGallery } from './PresentGallery'
import { PermissionPanel } from './settings/PermissionPanel'

function ShieldIcon() {
  return (
    <svg
      viewBox="0 0 20 20"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M10 2.4 4 4.8v4.6c0 4 2.6 6.8 6 8.2 3.4-1.4 6-4.2 6-8.2V4.8L10 2.4Z" />
      <path d="M10 6.8v3.8" />
      <circle cx="10" cy="13.4" r="0.7" fill="currentColor" stroke="none" />
    </svg>
  )
}

function QuestionIcon() {
  return (
    <svg
      viewBox="0 0 20 20"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 4.8A2.2 2.2 0 0 1 6.2 2.6h7.6A2.2 2.2 0 0 1 16 4.8v7.4a2.2 2.2 0 0 1-2.2 2.2H9l-3.6 2.8v-2.8H6.2A2.2 2.2 0 0 1 4 12.2V4.8Z" />
      <path d="M8.4 7.3a1.7 1.7 0 0 1 3.2.8c0 1.1-1.6 1.3-1.6 2.3" />
      <circle cx="10" cy="12.6" r="0.65" fill="currentColor" stroke="none" />
    </svg>
  )
}

/**
 * ask_human / approval dialog.
 *
 * - Binary confirmations (`shell_approval` / `tool_approval`) render strictly
 *   two explicit buttons ("拒绝" / "允许执行"), a structured rule badge, and a
 *   dedicated scrollable monospace code preview for shell commands.
 * - `ask_human` renders Markdown body text, selectable radio rows + "其他 / 自定义",
 *   or a styled text input.
 */
export function HitlDialog() {
  const pending = useSyncExternalStore(subscribeHitl, getPendingHitl, getPendingHitl)
  const [answer, setAnswer] = useState('')
  const [choice, setChoice] = useState<number | null>(null)
  const [other, setOther] = useState(false)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [showPolicy, setShowPolicy] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const denyBtnRef = useRef<HTMLButtonElement>(null)

  const options = pending?.options ?? []
  const pendingId = pending?.id ?? null

  useEffect(() => {
    setAnswer('')
    setChoice(null)
    setOther(options.length === 0)
    setBusy(false)
    setCopied(false)
    setShowPolicy(false)
  }, [pendingId, options.length])

  const view = pending && !pending.present ? buildHitlView(pending) : null
  const isBinary = view?.mode === 'binary_confirm'

  useEffect(() => {
    if (!isBinary || !pendingId) return
    // Focus the safe "拒绝" action by default so an accidental Enter never
    // blindly approves a dangerous shell command.
    const timer = window.setTimeout(() => denyBtnRef.current?.focus(), 0)
    return () => window.clearTimeout(timer)
  }, [isBinary, pendingId])

  useEffect(() => {
    if (!isBinary || !pending || busy) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        if (showPolicy) {
          setShowPolicy(false)
          return
        }
        void (async () => {
          setBusy(true)
          try {
            const ok = await tuiRespond(pending.id, 'no', pending.sessionId)
            if (ok) clearPendingHitl(pending.id)
          } finally {
            setBusy(false)
          }
        })()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isBinary, pending, busy, showPolicy])

  if (!pending) return null
  if (pending.present) return <PresentGallery pending={pending} />
  if (!view) return null

  const chosen = choice != null ? options[choice] : undefined
  const text = (other || options.length === 0 ? answer.trim() : (chosen?.value ?? '')).trim()
  const canSubmit = Boolean(text) && !busy

  const send = async (value: string) => {
    if (!value || busy) return
    setBusy(true)
    try {
      const ok = await tuiRespond(pending.id, value, pending.sessionId)
      if (!ok) return
      clearPendingHitl(pending.id)
      setAnswer('')
      setChoice(null)
      setOther(options.length === 0)
    } finally {
      setBusy(false)
    }
  }

  const copyCommand = async () => {
    if (!view.command || typeof navigator === 'undefined' || !navigator.clipboard) return
    try {
      await navigator.clipboard.writeText(view.command)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1600)
    } catch {
      /* ignore clipboard failures */
    }
  }

  const pickOther = () => {
    setOther(true)
    setChoice(null)
    window.setTimeout(() => inputRef.current?.focus(), 0)
  }

  return (
    <div className="modal-back hitl-back" role="presentation">
      <div
        className="modal hitl-modal"
        data-mode={view.mode}
        data-risk={view.risk}
        role="dialog"
        aria-modal="true"
        aria-labelledby="hitl-title"
      >
        <div className="hitl-head">
          <div className="hitl-badge" data-risk={view.risk} aria-hidden="true">
            {view.mode === 'binary_confirm' ? <ShieldIcon /> : <QuestionIcon />}
          </div>
          <div className="hitl-head-copy">
            <div className="hitl-title-row">
              <h2 id="hitl-title">{view.title}</h2>
              {view.rule ? <span className="hitl-chip hitl-chip-rule">{view.rule}</span> : null}
              {view.shellEnv ? <span className="hitl-chip">{view.shellEnv}</span> : null}
            </div>
            {view.subtitle ? <p className="hitl-subtitle">{view.subtitle}</p> : null}
          </div>
        </div>

        <div className="hitl-body">
          {view.markdownPrompt ? (
            <div className="hitl-prompt markdown-body">
              <MarkdownBody text={view.markdownPrompt} />
            </div>
          ) : null}

          {view.command ? (
            <div className="hitl-code-card">
              <div className="hitl-code-head">
                <span>待执行命令</span>
                <button type="button" className="hitl-code-copy" onClick={() => void copyCommand()}>
                  {copied ? '已复制' : '复制'}
                </button>
              </div>
              <pre className="hitl-code">
                <code>{view.command}</code>
              </pre>
            </div>
          ) : null}

          {view.mode === 'question' && options.length > 0 ? (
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

          {view.mode === 'question' && (other || options.length === 0) ? (
            <input
              ref={inputRef}
              className="hitl-input"
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
              placeholder={pending.suggest || '输入回答…'}
              autoFocus={options.length === 0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) void send(text)
              }}
            />
          ) : null}
          {view.mode === 'binary_confirm' && showPolicy ? (
            <div className="hitl-policy-drawer">
              <div className="hitl-policy-head">
                <span>权限黑名单策略（保存后立即生效）</span>
                <button
                  type="button"
                  className="hitl-policy-close"
                  onClick={() => setShowPolicy(false)}
                >
                  收起
                </button>
              </div>
              <PermissionPanel />
            </div>
          ) : null}
        </div>

        <div className="modal-actions hitl-foot">
          {view.mode === 'binary_confirm' ? (
            <>
              <div className="hitl-foot-left">
                <span className="hitl-kbd-hint">Esc {showPolicy ? '收起策略' : '拒绝'}</span>
                <button
                  type="button"
                  className="hitl-policy-toggle"
                  aria-expanded={showPolicy}
                  onClick={() => setShowPolicy((value) => !value)}
                >
                  {showPolicy ? '隐藏权限策略' : '记住此类规则 / 权限策略…'}
                </button>
              </div>
              <div className="hitl-foot-buttons">
                <button
                  ref={denyBtnRef}
                  type="button"
                  className="hitl-btn hitl-btn-deny"
                  disabled={busy}
                  onClick={() => void send('no')}
                >
                  {view.denyLabel}
                </button>
                <button
                  type="button"
                  className={`hitl-btn hitl-btn-allow${view.risk === 'danger' ? ' is-danger' : ''}`}
                  disabled={busy}
                  onClick={() => void send('yes')}
                >
                  {view.allowLabel}
                </button>
              </div>
            </>
          ) : (
            <div className="hitl-foot-buttons">
              {pending.suggest && options.length === 0 ? (
                <button
                  type="button"
                  className="hitl-btn hitl-btn-deny"
                  disabled={busy}
                  onClick={() => {
                    setAnswer(pending.suggest || '')
                    void send(pending.suggest || '')
                  }}
                >
                  采用建议
                </button>
              ) : null}
              <button
                type="button"
                className="hitl-btn hitl-btn-allow"
                disabled={!canSubmit}
                onClick={() => void send(text)}
              >
                {view.allowLabel}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
