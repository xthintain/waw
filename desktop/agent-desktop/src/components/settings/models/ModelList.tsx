import { useEffect, useMemo, useRef, useState } from 'react'
import { formatTokens } from '../../../llm/format'
import { isModelAuto } from '../../../llm/model-auto'
import { activateModel, addModel, setModelsEnabled, updateModel } from '../../../llm/store'
import type { DesktopModel, DesktopProvider } from '../../../llm/types'
import { Field } from './Field'

/**
 * 某个提供商的模型列表：搜索、批量开关、逐行启用/设为默认、手动添加。
 *
 * 搜索是这一层自己的状态：批量操作只作用于「当前看得见」的行，所以两者必须
 * 同源，否则用户会对着 5 行结果按下「全部启用」，然后发现 200 行都被打开。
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
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [adding, setAdding] = useState(false)
  const [requestId, setRequestId] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [addError, setAddError] = useState('')
  const search = useRef<HTMLInputElement>(null)

  useEffect(() => {
    setQuery('')
    setNote('')
    setAdding(false)
    setAddError('')
  }, [provider.id])

  // 搜索框自带 Ctrl K：设计稿里标在输入框右侧，键位在这里落地。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k') return
      event.preventDefault()
      search.current?.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const normalized = query.trim().toLowerCase()
  const visible = useMemo(() => {
    if (!normalized) return models
    return models.filter((model) =>
      `${model.label} ${model.modelId}`.toLowerCase().includes(normalized),
    )
  }, [models, normalized])

  const searching = normalized.length > 0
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
      <div className="catalog-search model-search">
        <svg className="catalog-search-icon" width="14" height="14" viewBox="0 0 14 14" aria-hidden>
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
          ref={search}
          className="theme-field catalog-search-input"
          type="search"
          value={query}
          placeholder="搜索模型名称或请求 ID"
          aria-label="搜索模型"
          onChange={(event) => setQuery(event.target.value)}
        />
        {searching ? (
          <button
            type="button"
            className="catalog-search-clear"
            aria-label="清除搜索"
            onClick={() => setQuery('')}
          >
            清除
          </button>
        ) : (
          <kbd className="catalog-search-kbd">Ctrl K</kbd>
        )}
      </div>

      <div className="model-list-head">
        <span className="settings-row-note">
          {searching ? `${visible.length} / ${models.length} 个模型` : `${models.length} 个模型`}
          {note ? ` · ${note}` : ''}
        </span>
        <div className="models-box-head-actions">
          <button
            type="button"
            className="btn ghost"
            disabled={busy || allVisibleEnabled}
            onClick={() => setAll(true)}
          >
            全部启用
          </button>
          <button
            type="button"
            className="btn ghost"
            disabled={busy || allVisibleHidden}
            onClick={() => setAll(false)}
          >
            全部隐藏
          </button>
        </div>
      </div>

      {visible.length === 0 ? (
        <p className="settings-row-note models-empty">
          {models.length === 0 ? '暂无模型，点「从上游同步」或手动添加。' : '无匹配模型'}
        </p>
      ) : (
        <ul className="model-list">
          {visible.map((model) => (
            <ModelRow
              key={model.id}
              model={model}
              provider={provider}
              isDefault={model.id === activeModelId}
              onOpen={() => onOpenModel(model.id)}
              onActivate={() => void activateModel(model.id)}
              onToggle={() => void updateModel(model.id, { enabled: !model.enabled })}
            />
          ))}
        </ul>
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
        <button type="button" className="btn ghost add-model-btn" onClick={() => setAdding(true)}>
          手动添加模型
        </button>
      )}
    </div>
  )
}

function ModelRow({
  model,
  provider,
  isDefault,
  onOpen,
  onActivate,
  onToggle,
}: {
  model: DesktopModel
  provider: DesktopProvider
  isDefault: boolean
  onOpen: () => void
  onActivate: () => void
  onToggle: () => void
}) {
  const auto = isModelAuto(model, provider)
  return (
    <li className={model.enabled ? 'model-row' : 'model-row off'}>
      <button type="button" className="model-row-main" onClick={onOpen}>
        <span className="model-row-name">
          <strong>{model.label || model.modelId}</strong>
          {/* 默认由实心星标表达、隐藏由整行变淡表达；只有「改过默认参数」需要说明。 */}
          {auto ? null : <i className="chip subtle">自定义</i>}
        </span>
        <span className="model-row-meta">
          {model.modelId} · 上下文 {formatTokens(model.contextTokens)} · 输出{' '}
          {formatTokens(model.maxOutputTokens)}
          {model.reasoningEnabled ? ` · 推理 ${model.defaultReasoningEffort}` : ''}
        </span>
      </button>
      <div className="model-row-actions">
        <button
          type="button"
          className={isDefault ? 'model-star on' : 'model-star'}
          aria-label={`把 ${model.label || model.modelId} 设为默认`}
          title={isDefault ? '当前默认' : model.enabled ? '设为默认' : '先启用再设为默认'}
          disabled={isDefault || !model.enabled}
          onClick={onActivate}
        >
          ★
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
