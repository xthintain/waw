// ui::present：画廊画在聊天主栏（非弹窗）。图片用 AuthImage 直接出在主页面。
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { PendingHitl, PresentItem } from '@waw/shared-types'
import { getAgentWs } from '../../services/agent-ws'
import { useUiStore } from '../../stores/ui.store'
import { isNativePresentItem, PresentImageGrid } from './PresentImageGrid'
import { PresentSandbox } from './PresentSandbox'

export function PresentPanel({
  pending,
  onRespond,
}: {
  pending: PendingHitl
  onRespond: (response: string) => void
}) {
  const present = pending.present
  const mode = present?.mode ?? 'pick_one'
  const allowSkip = present?.allowSkip === true
  const items = present?.items ?? []
  const [selected, setSelected] = useState<string[]>(() =>
    mode === 'confirm' ? items.map((i) => i.id) : [],
  )
  const [comment, setComment] = useState('')
  useEffect(() => {
    setSelected(mode === 'confirm' ? items.map((i) => i.id) : [])
    setComment('')
  }, [pending.callId])
  const nativeItems = items.filter(isNativePresentItem)
  const otherItems = items.filter((i) => !isNativePresentItem(i))
  const useSandbox = otherItems.length > 0 || Boolean(present?.html?.trim() || present?.css?.trim())

  const commentTrimmed = comment.trim()
  const canSubmit = useMemo(() => {
    if (mode === 'confirm') return true
    return selected.length > 0 || commentTrimmed.length > 0
  }, [mode, selected.length, commentTrimmed])

  const pick = (id: string): void => {
    if (mode === 'confirm') return
    if (mode === 'pick_one') {
      setSelected((cur) => (cur.length === 1 && cur[0] === id ? [] : [id]))
      return
    }
    setSelected((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]))
  }

  const submit = (action: 'select' | 'skip' | 'ack' | 'reject'): void => {
    const chosen = action === 'skip' || action === 'reject' ? [] : selected
    const resolved =
      action === 'select' && chosen.length === 0 && commentTrimmed ? 'reject' : action
    const titles = chosen
      .map((id) => items.find((i) => i.id === id))
      .filter((x): x is PresentItem => Boolean(x))
      .map((i) => i.title ?? i.filename ?? i.id)
    onRespond(
      JSON.stringify({
        action: resolved,
        mode,
        layout: present?.layout,
        selected: chosen,
        titles,
        comment: commentTrimmed || undefined,
      }),
    )
  }

  return (
    <section className="chat-present" aria-label={pending.prompt || '请选择'}>
      <header className="present-head">
        <div className="present-head__copy">
          <p className="present-kicker">向你展示</p>
          <h2 className="present-head__title">{pending.prompt || '请选择'}</h2>
          <p className="present-head__hint">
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
      <div className="present-stage">
        {nativeItems.length > 0 ? (
          <PresentImageGrid
            callId={pending.callId}
            items={nativeItems}
            selected={selected}
            onPick={mode === 'confirm' ? undefined : pick}
            layout={present?.layout}
          />
        ) : null}
        {useSandbox && present ? (
          <div className={nativeItems.length ? 'present-sandbox-wrap' : undefined}>
            <PresentSandbox
              present={{ ...present, mode, items: otherItems.length ? otherItems : present.items }}
              onSelectionChange={setSelected}
              fill={nativeItems.length === 0}
            />
          </div>
        ) : null}
      </div>
      <div className="present-foot">
        <label className="present-comment">
          <span>补充说明（可选）</span>
          <textarea
            className="ui-field"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder="例如：都不合适、用第二张、图里红框那块"
          />
        </label>
        <div className="present-actions">
          {allowSkip ? (
            <button type="button" className="ui-btn-ghost" onClick={() => submit('skip')}>
              跳过
            </button>
          ) : null}
          <button
            type="button"
            className="ui-btn-primary"
            disabled={!canSubmit}
            onClick={() => submit(mode === 'confirm' ? 'ack' : 'select')}
          >
            {mode === 'confirm'
              ? '我看过了'
              : selected.length === 0 && commentTrimmed
                ? '提交反馈'
                : '确认选择'}
          </button>
        </div>
      </div>
    </section>
  )
}

export function ChatMainStage({ children }: { children: ReactNode }) {
  const hitl = useUiStore((s) => s.globalHitl)
  const activeSessionId = useUiStore((s) => s.activeSessionId)
  const present =
    hitl?.kind === 'present' &&
    (!hitl.sessionId || !activeSessionId || hitl.sessionId === activeSessionId)
      ? hitl
      : null

  return (
    <>
      {children}
      {present ? (
        <PresentPanel
          key={present.callId}
          pending={present}
          onRespond={(response) => {
            getAgentWs().send({
              type: 'hitl_response',
              callId: present.callId,
              response,
            })
            useUiStore.getState().clearGlobalHitlByCallId(present.callId)
          }}
        />
      ) : null}
    </>
  )
}
