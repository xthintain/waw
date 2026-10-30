import { useEffect, useMemo, useState } from 'react'
import { tuiProbeModels } from '../../../agent/tui-bridge'
import { formatTokens } from '../../../llm/format'
import { isModelAuto } from '../../../llm/model-auto'
import { wireLabel } from '../../../llm/presets'
import {
  activateModel,
  addModel,
  importModels,
  maskApiKey,
  setModelsEnabled,
  updateModel,
} from '../../../llm/store'
import type { DesktopModel, DesktopProvider } from '../../../llm/types'
import { Field } from './Field'
import { ProviderIcon } from '../ProviderIcon'

/**
 * 右栏：连接摘要 + 上游同步 + 模型行。
 *
 * 每个模型行只留两个控件（★ 设为默认 / ⏻ 启用），其余操作进入模型配置页，
 * 避免一屏全是按钮。
 */
export function ProviderDetail({
  provider,
  models,
  activeModelId,
  note,
  onEditProvider,
  onOpenModel,
}: {
  provider: DesktopProvider
  models: DesktopModel[]
  activeModelId: string | null
  note: string | null
  onEditProvider: () => void
  onOpenModel: (modelId: string) => void
}) {
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [syncNote, setSyncNote] = useState('')
  const [adding, setAdding] = useState(false)
  const [requestId, setRequestId] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [addError, setAddError] = useState('')

  useEffect(() => {
    setQuery('')
    setSyncNote('')
    setAdding(false)
    setAddError('')
  }, [provider.id])

  const normalized = query.trim().toLowerCase()
  const visible = useMemo(() => {
    if (!normalized) return models
    return models.filter((model) =>
      `${model.label} ${model.modelId}`.toLowerCase().includes(normalized),
    )
  }, [models, normalized])

  const enabledCount = models.filter((item) => item.enabled).length
  const searching = normalized.length > 0
  const allVisibleEnabled = visible.length > 0 && visible.every((item) => item.enabled)
  const allVisibleHidden = visible.length > 0 && visible.every((item) => !item.enabled)

  const sync = () => {
    setBusy(true)
    setSyncNote('')
    void tuiProbeModels({
      baseUrl: provider.baseUrl,
      apiKey: provider.apiKey,
      wireFormat: provider.wireFormat,
      authStrategy: provider.authStrategy,
    })
      .then(async (result) => {
        if (!result.ok) {
          setBusy(false)
          setSyncNote(`同步失败：${result.error ?? '无法获取上游模型'}`)
          return
        }
        const ids = result.models.map((item) => item.id)
        if (ids.length === 0) {
          setBusy(false)
          setSyncNote('上游返回空列表')
          return
        }
        const imported = await importModels(provider.id, ids)
        setBusy(false)
        setSyncNote(
          imported.added.length > 0
            ? `新导入 ${imported.added.length} 个（默认隐藏）· 已存在 ${imported.duplicated.length} 个`
            : `上游 ${ids.length} 个模型均已在本地`,
        )
      })
      .catch((error) => {
        setBusy(false)
        setSyncNote(`同步失败：${error instanceof Error ? error.message : '未知错误'}`)
      })
  }

  const setAll = (enabled: boolean) => {
    setBusy(true)
    void setModelsEnabled(
      visible.map((item) => item.id),
      enabled,
    ).then(() => {
      setBusy(false)
      setSyncNote(
        `${enabled ? '已启用' : '已隐藏'} ${visible.length} 个${searching ? '匹配' : ''}模型`,
      )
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
    <div className="provider-detail">
      <div className="provider-detail-head">
        <ProviderIcon presetId={provider.presetId} name={provider.name} size={36} />
        <div className="provider-detail-copy">
          <div className="provider-detail-title">
            <strong>{provider.name}</strong>
            <i className="chip">{wireLabel(provider.wireFormat)}</i>
            <i className="chip">{provider.presetId ? '预设' : 'Custom'}</i>
          </div>
          <p className="provider-detail-url">{provider.baseUrl}</p>
          <p className="provider-detail-meta">
            <i className={provider.apiKey.trim() ? 'dot on' : 'dot'} />
            {maskApiKey(provider.apiKey)}
            <span>·</span>
            {enabledCount}/{models.length} 可用
          </p>
        </div>
        <div className="provider-detail-actions">
          <button type="button" className="btn ghost" onClick={onEditProvider}>
            连接配置
          </button>
          <button type="button" className="btn ghost" disabled={busy} onClick={sync}>
            {busy ? '同步中…' : '从上游同步'}
          </button>
        </div>
      </div>

      {note ? <p className="settings-row-note provider-detail-note">{note}</p> : null}
      {syncNote ? <p className="settings-row-note provider-detail-note">{syncNote}</p> : null}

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
          className="theme-field catalog-search-input"
          type="search"
          value={query}
          placeholder="搜索模型名称或请求 ID…"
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
        ) : null}
      </div>

      <div className="model-list-head">
        <span className="settings-row-note">
          {searching ? `${visible.length} / ${models.length} 个模型` : `${models.length} 个模型`}
          {searching ? ' · 批量操作只影响匹配项' : ''}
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
          {isDefault ? <i className="chip">默认</i> : null}
          {!model.enabled ? <i className="chip">隐藏</i> : null}
          <i className="chip">{auto ? '自动' : '自定义'}</i>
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
