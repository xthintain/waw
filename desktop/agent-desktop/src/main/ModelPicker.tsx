import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { tuiFetchLlm } from '../agent/tui-host-api'
import { getHostLlm, subscribeHostLlm } from '../agent/tui-llm-sync'
import { ModelsPanel } from '../components/settings/models/ModelsPanel'
import { activateModel, useLlmHub } from '../llm/store'
import { setSessionModel } from '../llm/session-models'
import { UiSlot } from '../plugin/UiSlot'
import { useDesktop } from '../store'
import type { DesktopModel, DesktopProvider } from '../llm/types'
import { formatTokens } from '../llm/format'
import { enabledFirst } from '../llm/model-order'

export type ModelDialogTab = 'switch' | 'manage'

let pendingModelDialogTab: ModelDialogTab = 'switch'
const modelDialogTabListeners = new Set<(tab: ModelDialogTab) => void>()

export function requestModelDialogTab(tab: ModelDialogTab): void {
  pendingModelDialogTab = tab
  for (const listener of modelDialogTabListeners) listener(tab)
}

function peekModelDialogTab(): ModelDialogTab {
  return pendingModelDialogTab
}

type Group = {
  provider: DesktopProvider
  models: DesktopModel[]
}

function useModelGroups(): Group[] {
  const hub = useLlmHub()
  return useMemo(() => {
    const list: Group[] = []
    for (const provider of hub.providers) {
      // Enabled models first, catalog order kept inside each group: a picker
      // is read top-down, and a disabled row between two live ones buries
      // what the user can actually choose.
      const models = enabledFirst(hub.models.filter((item) => item.providerId === provider.id))
      if (models.length === 0) continue
      list.push({ provider, models })
    }
    return list
  }, [hub.providers, hub.models])
}

export function ModelPickerMenu({ onPicked }: { onPicked?: () => void }) {
  const hub = useLlmHub()
  const groups = useModelGroups()
  const { state, dispatch } = useDesktop()
  // The choice belongs to the conversation, not to the process-wide pointer.
  const boundId = state.sessions.find((item) => item.id === state.activeSessionId)?.modelId ?? null
  const selectedId = boundId ?? hub.activeModelId

  if (groups.length === 0) {
    return <p className="model-picker-empty">尚未配置模型</p>
  }

  return (
    <>
      {groups.map(({ provider, models }) => (
        <div key={provider.id} className="model-picker-group">
          <div className="model-picker-group-label">{provider.name}</div>
          <ul>
            {models.map((model) => {
              const selected = model.id === selectedId
              const available = model.enabled
              return (
                <li key={model.id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className={
                      selected
                        ? 'model-picker-option on'
                        : available
                          ? 'model-picker-option'
                          : 'model-picker-option off'
                    }
                    disabled={!available}
                    onClick={() => {
                      if (!available) return
                      const sessionId = state.activeSessionId
                      // Conversations that never picked a model were implicitly
                      // following the global pointer. Pin them to the model they
                      // are using RIGHT NOW before moving the pointer, otherwise
                      // selecting a model here would retarget every one of them.
                      const previous = hub.activeModelId
                      if (previous) {
                        for (const other of state.sessions) {
                          if (other.id === sessionId || other.modelId) continue
                          setSessionModel(other.id, previous)
                          dispatch({
                            type: 'session-model',
                            sessionId: other.id,
                            modelId: previous,
                          })
                        }
                      }
                      setSessionModel(sessionId, model.id)
                      dispatch({ type: 'session-model', sessionId, modelId: model.id })
                      void activateModel(model.id).then(() => onPicked?.())
                    }}
                  >
                    <span className="model-picker-option-main">
                      <strong>{model.label || model.modelId}</strong>
                      <span className="model-picker-option-id">{model.modelId}</span>
                    </span>
                    <span className="model-picker-option-side">
                      <span>{formatTokens(model.contextTokens)}</span>
                      <i
                        className={available ? 'dot on' : 'dot'}
                        title={available ? '可用' : '已禁用'}
                      />
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        </div>
      ))}
    </>
  )
}

export function ModelPicker() {
  const hub = useLlmHub()
  const { state, dispatch } = useDesktop()
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  const boundId = state.sessions.find((item) => item.id === state.activeSessionId)?.modelId ?? null
  const active = hub.models.find((item) => item.id === (boundId ?? hub.activeModelId)) ?? null
  const activeProvider = active ? hub.providers.find((item) => item.id === active.providerId) : null
  // The pickers show this client's intent; the host keeps its own pointer, which
  // another window can move. Mark the divergence instead of hiding it.
  const host = useSyncExternalStore(subscribeHostLlm, getHostLlm, getHostLlm)
  const drift = Boolean(host && active && host.model !== active.modelId)

  useEffect(() => {
    if (!open) return
    const onPointer = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // Esc closes this menu; it must not reach the shell's 中断 binding.
      event.stopPropagation()
      setOpen(false)
    }
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  const label = active
    ? active.label || active.modelId
    : hub.models.length === 0
      ? '无模型'
      : '选择模型'

  return (
    <div className="model-picker" ref={rootRef}>
      <button
        type="button"
        className="model-picker-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        title={activeProvider ? `${activeProvider.name} · ${label}` : label}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="model-picker-name">{label}</span>
        {drift ? (
          <span
            className="model-picker-drift"
            title={`宿主运行时：${host?.model ?? ''}；本轮会按当前选择发送`}
          />
        ) : null}
        {active ? (
          <span className="model-picker-meta">{formatTokens(active.contextTokens)}</span>
        ) : null}
        <span className="model-picker-chevron" data-open={open ? '1' : '0'}>
          ▾
        </span>
      </button>

      {open ? (
        <div className="model-picker-menu" role="listbox" aria-label="模型">
          <div className="model-picker-scroll">
            <ModelPickerMenu onPicked={() => setOpen(false)} />
          </div>
          <div className="model-picker-footer">
            <button
              type="button"
              className="model-picker-settings-btn"
              onClick={() => {
                setOpen(false)
                requestModelDialogTab('manage')
                dispatch({ type: 'dialog', dialog: 'model' })
              }}
            >
              ⚙ 打开模型与供应商设置…
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
}

export function ModelPickerDialog() {
  const hub = useLlmHub()
  const { state, dispatch } = useDesktop()
  const [hostModel, setHostModel] = useState<string | null>(null)
  const [tab, setTab] = useState<ModelDialogTab>(() => peekModelDialogTab())
  const boundId = state.sessions.find((item) => item.id === state.activeSessionId)?.modelId ?? null
  const active = hub.models.find((item) => item.id === (boundId ?? hub.activeModelId)) ?? null
  const provider = active ? hub.providers.find((item) => item.id === active.providerId) : null

  useEffect(() => {
    pendingModelDialogTab = 'switch'
    const listener = (next: ModelDialogTab) => setTab(next)
    modelDialogTabListeners.add(listener)
    return () => {
      modelDialogTabListeners.delete(listener)
    }
  }, [])

  useEffect(() => {
    void tuiFetchLlm().then((snap) => setHostModel(snap?.model ?? null))
  }, [hub.activeModelId])

  return (
    <>
      <div className="model-dialog-head">
        <h2 id="desk-dialog-title">{tab === 'manage' ? '模型与供应商' : '选择模型'}</h2>
        <div className="model-dialog-tabs" role="tablist" aria-label="模型中心视图">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'switch'}
            className={tab === 'switch' ? 'model-dialog-tab on' : 'model-dialog-tab'}
            onClick={() => setTab('switch')}
          >
            切换模型
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'manage'}
            className={tab === 'manage' ? 'model-dialog-tab on' : 'model-dialog-tab'}
            onClick={() => setTab('manage')}
          >
            模型与供应商
          </button>
        </div>
      </div>

      {tab === 'switch' ? (
        <>
          {active ? (
            <p className="model-dialog-current">
              当前：{provider ? `${provider.name} · ` : ''}
              {active.label || active.modelId}
              <span>{formatTokens(active.contextTokens)}</span>
            </p>
          ) : (
            <p className="model-dialog-current">尚未选择模型</p>
          )}
          {hostModel ? (
            <p className="model-dialog-current settings-hint">
              TUI 运行时：{hostModel}（下一轮生效）
            </p>
          ) : null}
          <div className="model-dialog-list" role="listbox" aria-label="模型">
            <ModelPickerMenu onPicked={() => dispatch({ type: 'dialog', dialog: null })} />
          </div>
        </>
      ) : (
        <div className="model-dialog-manage">
          <UiSlot id="settings.models">
            <ModelsPanel />
          </UiSlot>
        </div>
      )}

      <div className="modal-actions">
        <button
          type="button"
          className="btn ghost"
          onClick={() => dispatch({ type: 'dialog', dialog: null })}
        >
          关闭
        </button>
      </div>
    </>
  )
}
