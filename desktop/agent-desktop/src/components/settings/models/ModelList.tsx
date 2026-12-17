import { useEffect, useMemo, useState } from 'react'
import { formatTokens } from '../../../llm/format'
import { isModelAuto } from '../../../llm/model-auto'
import {
  activateModel,
  addModel,
  reorderModels,
  setModelsEnabled,
  updateModel,
} from '../../../llm/store'
import type { DesktopModel, DesktopProvider } from '../../../llm/types'
import { Field } from './Field'

type FilterMode = 'all' | 'enabled' | 'custom'

/**
 * 某个提供商的模型列表：下划线筛选、无边框搜索、批量开关、逐行启用/设为默认/调顺序、手动添加。
 *
 * 批量操作仅作用于当前过滤后可见行，顺序沿用用户 `order` 字段。
 */
export function ModelList({
  provider,
  models,
  activeModelId,
  onOpenModel,
}: {
  provider: DesktopProvider
  models: DesktopModel[]
  activeModelId: string | null
  onOpenModel: (modelId: string) => void
}) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<FilterMode>('all')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [adding, setAdding] = useState(false)
  const [requestId, setRequestId] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [addError, setAddError] = useState('')

  useEffect(() => {
    setQuery('')
    setFilter('all')
    setNote('')
    setAdding(false)
    setAddError('')
  }, [provider.id])

  const ordered = useMemo(() => [...models].sort(compareModels), [models])
  const enabledCount = useMemo(() => ordered.filter((m) => m.enabled).length, [ordered])
  const customCount = useMemo(
    () => ordered.filter((m) => m.origin === 'manual' || !isModelAuto(m, provider)).length,
    [ordered, provider],
  )

  const normalized = query.trim().toLowerCase()
  const visible = useMemo(() => {
    return ordered.filter((model) => {
      if (filter === 'enabled' && !model.enabled) return false
      if (filter === 'custom' && model.origin !== 'manual' && isModelAuto(model, provider)) {
        return false
      }
      if (!normalized) return true
      return `${model.label} ${model.modelId}`.toLowerCase().includes(normalized)
    })
  }, [ordered, filter, provider, normalized])

  const enabledIds = useMemo(
    () => ordered.filter((model) => model.enabled).map((model) => model.id),
    [ordered],
  )

  const move = (model: DesktopModel, direction: -1 | 1) => {
    const index = enabledIds.indexOf(model.id)
    const target = index + direction
    if (index < 0 || target < 0 || target >= enabledIds.length) return
    const next = [...enabledIds]
    const a = next[index]!
    next[index] = next[target]!
    next[target] = a
    setBusy(true)
    void reorderModels(provider.id, next).then(() => setBusy(false))
  }

  const searching = normalized.length > 0 || filter !== 'all'
  const allVisibleEnabled = visible.length > 0 && visible.every((item) => item.enabled)
  const allVisibleHidden = visible.length > 0 && visible.every((item) => !item.enabled)

  const setAll = (enabled: boolean) => {
    setBusy(true)
    void setModelsEnabled(
      visible.map((item) => item.id),
      enabled,
    ).then(() => {
      setBusy(false)
      setNote(`${enabled ? '已启用' : '已隐藏'} ${visible.length} 个${searching ? '匹配' : ''}模型`)
    })
  }

  const submitAdd = () => {
    const modelId = requestId.trim()
    if (!modelId) {
      setAddError('模型 ID 不能为空')
      return
    }
    setBusy(true)
    void addModel({
      providerId: provider.id,
      modelId,
      label: displayName.trim() || undefined,
      enabled: true,
    }).then((result) => {
      setBusy(false)
      if (!result.ok || !result.model) {
        setAddError(result.reason ?? '添加失败')
        return
      }
      setAddError('')
      setRequestId('')
      setDisplayName('')
      setAdding(false)
      onOpenModel(result.model.id)
    })
  }

  return (
    <div className="model-list-wrap">
      <div className="open-toolbar">
        <div className="underline-tabs" role="tablist" aria-label="模型筛选">
          <button
            type="button"
            role="tab"
            aria-selected={filter === 'all'}
            className={filter === 'all' ? 'underline-tab on' : 'underline-tab'}
            onClick={() => setFilter('all')}
          >
            全部 <span>{ordered.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={filter === 'enabled'}
            className={filter === 'enabled' ? 'underline-tab on' : 'underline-tab'}
            onClick={() => setFilter('enabled')}
          >
            已启用 <span>{enabledCount}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={filter === 'custom'}
            className={filter === 'custom' ? 'underline-tab on' : 'underline-tab'}
            onClick={() => setFilter('custom')}
          >
            自定义 <span>{customCount}</span>
          </button>
        </div>

        <label className="inline-search model-inline-search">
          <svg width="13" height="13" viewBox="0 0 14 14" aria-hidden>
            <circle cx="6" cy="6" r="4.25" fill="none" stroke="currentColor" strokeWidth="1.4" />
            <path
              d="M9.2 9.2 12 12"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
            />
          </svg>
          <input
            type="search"
            value={query}
            placeholder="筛选模型名称或 ID…"
            aria-label="搜索模型"
            onChange={(event) => setQuery(event.target.value)}
          />
          {query.trim() ? (
            <button
              type="button"
              className="inline-search-clear"
              aria-label="清除搜索"
              onClick={() => setQuery('')}
            >
              ×
            </button>
          ) : null}
        </label>

        <div className="inline-batch-actions">
          <button
            type="button"
            className="text-action"
            disabled={busy || allVisibleEnabled}
            onClick={() => setAll(true)}
          >
            全启用
          </button>
          <span className="inline-slash" aria-hidden>
            /
          </span>
          <button
            type="button"
            className="text-action muted"
            disabled={busy || allVisibleHidden}
            onClick={() => setAll(false)}
          >
            全隐藏
          </button>
        </div>
      </div>

      {note ? <p className="settings-row-note model-list-note">{note}</p> : null}

      {visible.length === 0 ? (
        <p className="settings-row-note models-empty">
          {models.length === 0 ? '暂无模型。' : '无匹配模型'}
        </p>
      ) : (
        <>
          <div className="model-col-head" aria-hidden>
            <span>模型</span>
            <span>上下文 · 输出 · 推理</span>
            <span className="model-col-right">启用</span>
          </div>
          <ul className="model-list">
            {visible.map((model) => {
              const position = model.enabled ? enabledIds.indexOf(model.id) : -1
              return (
                <ModelRow
                  key={model.id}
                  model={model}
                  provider={provider}
                  isDefault={model.id === activeModelId}
                  order={position >= 0 ? position + 1 : null}
                  canMoveUp={position > 0}
                  canMoveDown={position >= 0 && position < enabledIds.length - 1}
                  busy={busy}
                  onMoveUp={() => move(model, -1)}
                  onMoveDown={() => move(model, 1)}
                  onOpen={() => onOpenModel(model.id)}
                  onActivate={() => void activateModel(model.id)}
                  onToggle={() => void updateModel(model.id, { enabled: !model.enabled })}
                />
              )
            })}
          </ul>
        </>
      )}

      {adding ? (
        <div className="add-model-form">
          <Field label="请求模型 ID">
            <input
              className="theme-field wide"
              value={requestId}
              placeholder="deepseek-chat"
              autoFocus
              onChange={(event) => setRequestId(event.target.value)}
            />
          </Field>
          <Field label="展示名称">
            <input
              className="theme-field wide"
              value={displayName}
              placeholder={requestId.trim() || 'DeepSeek Chat'}
              onChange={(event) => setDisplayName(event.target.value)}
            />
          </Field>
          {addError ? <p className="form-error">{addError}</p> : null}
          <div className="models-form-actions">
            <button
              type="button"
              className="btn ghost"
              disabled={busy}
              onClick={() => {
                setAdding(false)
                setAddError('')
              }}
            >
              取消
            </button>
            <button type="button" className="btn solid" disabled={busy} onClick={submitAdd}>
              {busy ? '添加中…' : '添加模型'}
            </button>
          </div>
        </div>
      ) : (
        <div className="model-list-foot">
          <button type="button" className="text-action accent" onClick={() => setAdding(true)}>
            + 手动添加自定义模型
          </button>
        </div>
      )}
    </div>
  )
}

function ModelRow({
  model,
  provider,
  isDefault,
  order,
  canMoveUp,
  canMoveDown,
  busy,
  onMoveUp,
  onMoveDown,
  onOpen,
  onActivate,
  onToggle,
}: {
  model: DesktopModel
  provider: DesktopProvider
  isDefault: boolean
  order: number | null
  canMoveUp: boolean
  canMoveDown: boolean
  busy: boolean
  onMoveUp: () => void
  onMoveDown: () => void
  onOpen: () => void
  onActivate: () => void
  onToggle: () => void
}) {
  const auto = isModelAuto(model, provider)
  const spec = [
    formatTokens(model.contextTokens),
    formatTokens(model.maxOutputTokens),
    model.reasoningEnabled ? model.defaultReasoningEffort : 'off',
  ].join(' · ')

  return (
    <li
      className={['model-row', isDefault ? 'default' : '', model.enabled ? '' : 'off']
        .filter(Boolean)
        .join(' ')}
    >
      <button type="button" className="model-row-main" onClick={onOpen}>
        <span className="model-row-name">
          {order !== null ? (
            <span className="model-row-order" aria-label={`启用顺序 ${order}`}>
              {order}
            </span>
          ) : null}
          <strong>{model.label || model.modelId}</strong>
          {isDefault ? <span className="model-tag accent">· 默认</span> : null}
          {auto ? null : <span className="model-tag">· 自定义</span>}
          {model.origin === 'manual' ? <span className="model-tag">· 手动</span> : null}
        </span>
        <span className="model-row-id">{model.modelId}</span>
      </button>

      <span className="model-row-spec" title={`上下文 / 输出 / 推理：${spec}`}>
        {spec}
      </span>

      <div className="model-row-actions">
        {model.enabled ? (
          <span className="model-order-actions">
            <button
              type="button"
              className="model-move"
              aria-label={`把 ${model.label || model.modelId} 上移`}
              title="上移（对话页选择器里更靠前）"
              disabled={busy || !canMoveUp}
              onClick={onMoveUp}
            >
              ↑
            </button>
            <button
              type="button"
              className="model-move"
              aria-label={`把 ${model.label || model.modelId} 下移`}
              title="下移"
              disabled={busy || !canMoveDown}
              onClick={onMoveDown}
            >
              ↓
            </button>
          </span>
        ) : null}
        <button
          type="button"
          className={isDefault ? 'model-star on' : 'model-star'}
          aria-label={`把 ${model.label || model.modelId} 设为默认`}
          title={isDefault ? '当前默认' : model.enabled ? '设为默认' : '先启用再设为默认'}
          disabled={isDefault || !model.enabled}
          onClick={onActivate}
        >
          {isDefault ? '★' : '☆'}
        </button>
        <button
          type="button"
          className="model-config-btn"
          aria-label={`配置 ${model.label || model.modelId}`}
          title="模型参数配置"
          onClick={onOpen}
        >
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
            <path
              d="M2 3.5h10M2 7h10M2 10.5h10"
              stroke="currentColor"
              strokeWidth="1.3"
              strokeLinecap="round"
            />
            <circle
              cx="5"
              cy="3.5"
              r="1.4"
              fill="var(--surface)"
              stroke="currentColor"
              strokeWidth="1.2"
            />
            <circle
              cx="9.5"
              cy="7"
              r="1.4"
              fill="var(--surface)"
              stroke="currentColor"
              strokeWidth="1.2"
            />
            <circle
              cx="6"
              cy="10.5"
              r="1.4"
              fill="var(--surface)"
              stroke="currentColor"
              strokeWidth="1.2"
            />
          </svg>
        </button>
        <button
          type="button"
          role="switch"
          aria-checked={model.enabled}
          aria-label={`对话中使用 ${model.label || model.modelId}`}
          className={model.enabled ? 'switch on' : 'switch'}
          title={model.enabled ? '对话页可选' : '对话页隐藏'}
          onClick={onToggle}
        >
          <span />
        </button>
      </div>
    </li>
  )
}

function compareModels(a: DesktopModel, b: DesktopModel): number {
  if (a.enabled !== b.enabled) return a.enabled ? -1 : 1
  if (a.order !== b.order) return a.order - b.order
  return a.modelId.localeCompare(b.modelId)
}
