import { useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  AUTH_OPTIONS,
  CATALOG_PAGE_SIZE,
  PROVIDER_PRESETS,
  REASONING_OPTIONS,
  WIRE_OPTIONS,
  categoryLabel,
  getPresetById,
  isCommonPreset,
  sortPresetsForCatalog,
  wireLabel,
} from '../../llm/presets'
import {
  MAPPABLE_EFFORTS,
  REASONING_DIALECT_OPTIONS,
  defaultEffortWireValues,
  resolveEffortWireValue,
  type MappableEffort,
} from '../../llm/reasoning'
import {
  DEFAULT_MODEL_CAPABILITIES,
  MODEL_CAPABILITY_OPTIONS,
  type ModelCapabilities,
  type ProviderPreset,
  type ReasoningDialect,
} from '../../llm/types'
import { apiProbeProviderModels } from '../../llm/api'
import { getModelHealthBusy, runModelHealthCheck, subscribeModelHealth } from '../../llm/health'
import {
  activateModel,
  addModel,
  installCustom,
  installFromPreset,
  maskApiKey,
  removeModel,
  removeProvider,
  syncLlmHubFromRemote,
  updateModel,
  updateProvider,
  useLlmHub,
} from '../../llm/store'
import type {
  AuthStrategy,
  DesktopModel,
  DesktopProvider,
  ReasoningEffort,
  WireFormat,
} from '../../llm/types'
import { ProviderIcon } from './ProviderIcon'
import { ThemeSelect } from './ThemeSelect'

type Sheet =
  | null
  | { kind: 'preset'; presetId: string }
  | { kind: 'custom' }
  | { kind: 'edit-provider'; providerId: string }
  | { kind: 'edit-model'; modelId: string }

export function ModelsPanel() {
  const hub = useLlmHub()
  const [sheet, setSheet] = useState<Sheet>(null)
  const [selectedProviderId, setSelectedProviderId] = useState<string | null>(null)
  const [selectedModelId, setSelectedModelId] = useState<string | null>(null)
  const [catalogQuery, setCatalogQuery] = useState('')
  const [catalogPage, setCatalogPage] = useState(0)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [healthBusy, setHealthBusy] = useState(getModelHealthBusy())
  const [healthNote, setHealthNote] = useState('')

  useEffect(() => {
    void syncLlmHubFromRemote()
  }, [])

  useEffect(() => subscribeModelHealth((checking) => setHealthBusy(checking)), [])

  const selectedProvider = hub.providers.find((item) => item.id === selectedProviderId) ?? null

  const selectedModel = useMemo(() => {
    if (!selectedProvider) return null
    const models = hub.models.filter((item) => item.providerId === selectedProvider.id)
    return models.find((item) => item.id === selectedModelId) ?? models[0] ?? null
  }, [hub.models, selectedProvider, selectedModelId])

  const activeModel = hub.models.find((item) => item.id === hub.activeModelId) ?? null
  const installedPresetIds = useMemo(
    () => new Set(hub.providers.map((item) => item.presetId).filter(Boolean) as string[]),
    [hub.providers],
  )
  const availablePresets = useMemo(
    () =>
      sortPresetsForCatalog(
        PROVIDER_PRESETS.filter((preset) => !installedPresetIds.has(preset.id)),
      ),
    [installedPresetIds],
  )

  const filteredPresets = useMemo(() => {
    const query = catalogQuery.trim().toLowerCase()
    if (!query) return availablePresets
    return availablePresets.filter((preset) => matchesCatalogQuery(preset, query))
  }, [availablePresets, catalogQuery])

  const catalogPageCount = Math.max(1, Math.ceil(filteredPresets.length / CATALOG_PAGE_SIZE))
  const safeCatalogPage = Math.min(catalogPage, catalogPageCount - 1)
  useEffect(() => {
    if (catalogPage !== safeCatalogPage) setCatalogPage(safeCatalogPage)
  }, [catalogPage, safeCatalogPage])
  useEffect(() => {
    setCatalogPage(0)
  }, [catalogQuery])
  const pagePresets = filteredPresets.slice(
    safeCatalogPage * CATALOG_PAGE_SIZE,
    safeCatalogPage * CATALOG_PAGE_SIZE + CATALOG_PAGE_SIZE,
  )
  const pageCommon = pagePresets.filter((preset) => isCommonPreset(preset.id))
  const pageOther = pagePresets.filter((preset) => !isCommonPreset(preset.id))
  const searching = catalogQuery.trim().length > 0

  if (sheet?.kind === 'preset') {
    return (
      <ProviderSetupSheet
        mode="add-preset"
        presetId={sheet.presetId}
        error={error}
        busy={busy}
        onCancel={() => {
          setError('')
          setSheet(null)
        }}
        onSubmitPreset={(input) => {
          setBusy(true)
          void installFromPreset(input).then((result) => {
            setBusy(false)
            if (!result.ok) {
              setError(result.reason ?? '添加失败')
              return
            }
            setError('')
            setSelectedProviderId(result.provider?.id ?? null)
            setSelectedModelId(result.model?.id ?? null)
            setSheet(null)
          })
        }}
      />
    )
  }

  if (sheet?.kind === 'custom') {
    return (
      <ProviderSetupSheet
        mode="add-custom"
        error={error}
        busy={busy}
        onCancel={() => {
          setError('')
          setSheet(null)
        }}
        onSubmitCustom={(input) => {
          setBusy(true)
          void installCustom(input).then((result) => {
            setBusy(false)
            if (!result.ok) {
              setError(result.reason ?? '添加失败')
              return
            }
            setError('')
            setSelectedProviderId(result.provider?.id ?? null)
            setSelectedModelId(result.model?.id ?? null)
            setSheet(null)
          })
        }}
      />
    )
  }

  if (sheet?.kind === 'edit-provider') {
    const provider = hub.providers.find((item) => item.id === sheet.providerId)
    if (!provider) {
      return (
        <section className="settings-section">
          <p className="settings-row-note">供应商不存在。</p>
          <button type="button" className="btn ghost" onClick={() => setSheet(null)}>
            返回
          </button>
        </section>
      )
    }
    return (
      <ProviderSetupSheet
        mode="edit"
        provider={provider}
        error={error}
        busy={busy}
        onCancel={() => {
          setError('')
          setSheet(null)
        }}
        onSubmitEdit={(patch) => {
          setBusy(true)
          void updateProvider(provider.id, patch).then((result) => {
            setBusy(false)
            if (!result.ok) {
              setError(result.reason ?? '保存失败')
              return
            }
            setError('')
            setSheet(null)
          })
        }}
        onDelete={() => {
          if (!confirm(`删除「${provider.name}」及其模型？`)) return
          setBusy(true)
          void removeProvider(provider.id).then(() => {
            setBusy(false)
            setSelectedProviderId(null)
            setSelectedModelId(null)
            setSheet(null)
          })
        }}
      />
    )
  }

  if (sheet?.kind === 'edit-model') {
    const model = hub.models.find((item) => item.id === sheet.modelId)
    const provider = model ? hub.providers.find((item) => item.id === model.providerId) : undefined
    if (!model || !provider) {
      return (
        <section className="settings-section">
          <p className="settings-row-note">模型不存在。</p>
          <button type="button" className="btn ghost" onClick={() => setSheet(null)}>
            返回
          </button>
        </section>
      )
    }
    return (
      <ModelConfigSheet
        provider={provider}
        model={model}
        error={error}
        busy={busy}
        onCancel={() => {
          setError('')
          setSheet(null)
        }}
        onSaved={() => {
          setError('')
          setSelectedProviderId(provider.id)
          setSelectedModelId(model.id)
          setSheet(null)
        }}
        onError={(reason) => setError(reason)}
        setBusy={setBusy}
      />
    )
  }

  return (
    <section className="settings-section models-panel">
      <div className="models-head">
        <div>
          <h3>模型</h3>
        </div>
      </div>

      <div className="settings-row">
        <div className="settings-row-copy">
          <span className="settings-row-label">当前默认</span>
        </div>
        <span className="settings-row-value">
          {activeModel ? (
            <>
              <i className="dot on" />
              {activeModel.label || activeModel.modelId}
            </>
          ) : (
            '未设置'
          )}
        </span>
      </div>

      {/* 已配置：单列卡片 */}
      <div className="models-box">
        <div className="models-box-head">
          <strong>提供商</strong>
          <div className="models-box-head-actions">
            <span className="settings-row-note">
              {hub.providers.length === 0 ? '尚未添加' : `${hub.providers.length} 个`}
              {healthNote ? ` · ${healthNote}` : ''}
            </span>
            {hub.models.length > 0 ? (
              <button
                type="button"
                className="btn ghost"
                disabled={healthBusy || busy}
                onClick={() => {
                  setHealthNote('')
                  void runModelHealthCheck().then((result) => {
                    if (!result) {
                      setHealthNote('检查失败')
                      return
                    }
                    const fail = result.results.filter((item) => !item.ok).length
                    const disabled = result.disabledIds.length
                    setHealthNote(
                      fail === 0
                        ? `全部可用 (${result.results.length})`
                        : `不可用 ${fail} · 已禁用 ${disabled}`,
                    )
                  })
                }}
              >
                {healthBusy ? '检查中…' : '检查可用性'}
              </button>
            ) : null}
          </div>
        </div>

        {hub.providers.length === 0 ? (
          <p className="settings-row-note models-empty">尚未添加提供商</p>
        ) : (
          <div className="provider-stack" role="list">
            {hub.providers.map((provider) => {
              const models = hub.models.filter((item) => item.providerId === provider.id)
              const expanded = selectedProvider?.id === provider.id
              const defaultModel =
                models.find((item) => item.id === hub.activeModelId) ?? models[0] ?? null
              return (
                <article
                  key={provider.id}
                  role="listitem"
                  className={expanded ? 'provider-card on' : 'provider-card'}
                >
                  <button
                    type="button"
                    className="provider-card-main"
                    aria-expanded={expanded}
                    onClick={() => {
                      if (expanded) {
                        setSelectedProviderId(null)
                        setSelectedModelId(null)
                        return
                      }
                      setSelectedProviderId(provider.id)
                      setSelectedModelId(null)
                    }}
                  >
                    <ProviderIcon
                      presetId={provider.presetId}
                      name={provider.name}
                      size={36}
                      className="provider-card-icon"
                    />
                    <div className="provider-card-body">
                      <div className="provider-card-title">
                        <strong>{provider.name}</strong>
                        <i className="chip">{wireLabel(provider.wireFormat)}</i>
                        {provider.presetId ? (
                          <i className="chip">预设</i>
                        ) : (
                          <i className="chip">Custom</i>
                        )}
                      </div>
                      <p className="provider-card-url">{provider.baseUrl}</p>
                      <p className="provider-card-meta">
                        <i className={provider.apiKey.trim() ? 'dot on' : 'dot'} />
                        {maskApiKey(provider.apiKey)}
                        <span>·</span>
                        {models.length} 个模型
                        {!expanded && defaultModel ? (
                          <>
                            <span>·</span>
                            {defaultModel.label || defaultModel.modelId}
                          </>
                        ) : null}
                      </p>
                    </div>
                    <span className="provider-card-chevron" data-open={expanded ? '1' : '0'}>
                      ▾
                    </span>
                  </button>

                  {expanded ? (
                    <>
                      <div className="provider-card-actions">
                        <button
                          type="button"
                          className="btn ghost"
                          onClick={() =>
                            setSheet({ kind: 'edit-provider', providerId: provider.id })
                          }
                        >
                          连接配置
                        </button>
                      </div>

                      <ProviderModelsBlock
                        provider={provider}
                        models={models}
                        selectedModelId={
                          selectedModel?.id ?? selectedModelId ?? models[0]?.id ?? null
                        }
                        activeModelId={hub.activeModelId}
                        onSelect={(modelKey) => {
                          setSelectedProviderId(provider.id)
                          setSelectedModelId(modelKey)
                        }}
                        onConfigure={(modelKey) => {
                          setSelectedProviderId(provider.id)
                          setSelectedModelId(modelKey)
                          setError('')
                          setSheet({ kind: 'edit-model', modelId: modelKey })
                        }}
                      />

                      <AdvancedConfigCard
                        provider={provider}
                        model={
                          models.find((item) => item.id === selectedModelId) ?? models[0] ?? null
                        }
                        onOpenModelConfig={(modelKey) => {
                          setSelectedProviderId(provider.id)
                          setSelectedModelId(modelKey)
                          setError('')
                          setSheet({ kind: 'edit-model', modelId: modelKey })
                        }}
                      />
                    </>
                  ) : null}
                </article>
              )
            })}
          </div>
        )}
      </div>

      {/* 可添加：搜索 + 常用 / 其他，每页 5 个 */}
      <div className="models-box">
        <div className="models-box-head">
          <strong>可添加</strong>
          <span className="settings-row-note">
            {filteredPresets.length > 0 ? `${safeCatalogPage + 1}/${catalogPageCount}` : ''}
            {searching ? ` · ${filteredPresets.length}` : ''}
          </span>
        </div>

        <div className="catalog-search">
          <svg
            className="catalog-search-icon"
            width="14"
            height="14"
            viewBox="0 0 14 14"
            aria-hidden
          >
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
            value={catalogQuery}
            placeholder="搜索提供商名称、模型或 URL…"
            aria-label="搜索提供商"
            onChange={(event) => setCatalogQuery(event.target.value)}
          />
          {searching ? (
            <button
              type="button"
              className="catalog-search-clear"
              aria-label="清除搜索"
              onClick={() => setCatalogQuery('')}
            >
              清除
            </button>
          ) : null}
        </div>

        {availablePresets.length === 0 ? (
          <p className="settings-row-note models-empty">已全部添加</p>
        ) : filteredPresets.length === 0 ? (
          <p className="settings-row-note models-empty">无匹配结果</p>
        ) : (
          <div className="catalog-stack">
            {pageCommon.length > 0 ? (
              <>
                <div className="catalog-group-label">常用提供商</div>
                {pageCommon.map((preset) => (
                  <CatalogPresetRow
                    key={preset.id}
                    preset={preset}
                    onAdd={() => setSheet({ kind: 'preset', presetId: preset.id })}
                  />
                ))}
              </>
            ) : null}
            {pageOther.length > 0 ? (
              <>
                <div className="catalog-group-label">其他提供商</div>
                {pageOther.map((preset) => (
                  <CatalogPresetRow
                    key={preset.id}
                    preset={preset}
                    onAdd={() => setSheet({ kind: 'preset', presetId: preset.id })}
                  />
                ))}
              </>
            ) : null}
          </div>
        )}

        {filteredPresets.length > 0 && catalogPageCount > 1 ? (
          <div className="catalog-pager">
            <button
              type="button"
              className="btn ghost"
              disabled={safeCatalogPage <= 0}
              onClick={() => setCatalogPage((page) => Math.max(0, page - 1))}
            >
              上一页
            </button>
            <span className="catalog-pager-dots" aria-label="页码">
              {Array.from({ length: catalogPageCount }, (_, index) => (
                <button
                  key={index}
                  type="button"
                  className={index === safeCatalogPage ? 'on' : undefined}
                  aria-current={index === safeCatalogPage ? 'page' : undefined}
                  onClick={() => setCatalogPage(index)}
                >
                  {index + 1}
                </button>
              ))}
            </span>
            <button
              type="button"
              className="btn ghost"
              disabled={safeCatalogPage >= catalogPageCount - 1}
              onClick={() => setCatalogPage((page) => Math.min(catalogPageCount - 1, page + 1))}
            >
              下一页
            </button>
          </div>
        ) : null}

        <div className="catalog-stack catalog-custom">
          <div className="catalog-row custom">
            <ProviderIcon name="Custom" size={32} />
            <div className="catalog-copy">
              <strong>Custom</strong>
              <span>完全自定义端点、协议与模型 ID</span>
            </div>
            <button
              type="button"
              className="btn ghost"
              onClick={() => setSheet({ kind: 'custom' })}
            >
              DIY
            </button>
          </div>
        </div>
      </div>
    </section>
  )
}

function matchesCatalogQuery(preset: ProviderPreset, query: string): boolean {
  const haystack = [
    preset.id,
    preset.name,
    preset.baseUrl,
    preset.defaultModel,
    preset.websiteUrl,
    preset.apiKeyUrl ?? '',
    categoryLabel(preset.category),
    wireLabel(preset.wireFormat),
    isCommonPreset(preset.id) ? '常用' : '其他',
  ]
    .join(' ')
    .toLowerCase()
  return haystack.includes(query)
}

function CatalogPresetRow({ preset, onAdd }: { preset: ProviderPreset; onAdd: () => void }) {
  return (
    <div className="catalog-row">
      <ProviderIcon presetId={preset.id} name={preset.name} size={32} />
      <div className="catalog-copy">
        <strong>{preset.name}</strong>
        <span>
          {categoryLabel(preset.category)} · {wireLabel(preset.wireFormat)} · 默认{' '}
          {preset.defaultModel}
        </span>
        <span className="catalog-url">{preset.baseUrl}</span>
      </div>
      <button type="button" className="btn solid" onClick={onAdd}>
        添加
      </button>
    </div>
  )
}

/** 提供商下模型列表：模型名 → 配置卡；启用 / 增删；远程 /models 勾选添加 */
function ProviderModelsBlock({
  provider,
  models,
  selectedModelId,
  activeModelId,
  onSelect,
  onConfigure,
}: {
  provider: DesktopProvider
  models: DesktopModel[]
  selectedModelId: string | null
  activeModelId: string | null
  onSelect: (modelId: string) => void
  onConfigure: (modelId: string) => void
}) {
  const [adding, setAdding] = useState(false)
  const [requestId, setRequestId] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [remoteBusy, setRemoteBusy] = useState(false)
  const [remoteIds, setRemoteIds] = useState<string[] | null>(null)
  const [remotePicked, setRemotePicked] = useState<Set<string>>(() => new Set())
  const [remoteError, setRemoteError] = useState('')

  const existingIds = useMemo(() => new Set(models.map((item) => item.modelId)), [models])

  const submitAdd = () => {
    setBusy(true)
    void addModel({
      providerId: provider.id,
      modelId: requestId.trim(),
      label: displayName.trim() || undefined,
      enabled: true,
    }).then((result) => {
      setBusy(false)
      if (!result.ok) {
        setError(result.reason ?? '添加失败')
        return
      }
      setError('')
      setRequestId('')
      setDisplayName('')
      setAdding(false)
      if (result.model) {
        onSelect(result.model.id)
        onConfigure(result.model.id)
      }
    })
  }

  const fetchRemote = () => {
    setRemoteBusy(true)
    setRemoteError('')
    void apiProbeProviderModels(provider.id)
      .then((result) => {
        setRemoteBusy(false)
        if (!result.ok) {
          setRemoteIds([])
          setRemoteError(result.error ?? '拉取失败')
          return
        }
        const ids = result.models.map((item) => item.id).filter((id) => !existingIds.has(id))
        setRemoteIds(ids)
        setRemotePicked(new Set())
        if (ids.length === 0) setRemoteError(result.models.length === 0 ? '上游无模型' : '均已添加')
      })
      .catch((err) => {
        setRemoteBusy(false)
        setRemoteIds([])
        setRemoteError(err instanceof Error ? err.message : '拉取失败')
      })
  }

  const addPickedRemote = () => {
    const ids = [...remotePicked]
    if (ids.length === 0) return
    setBusy(true)
    setRemoteError('')
    void (async () => {
      let lastId: string | null = null
      for (const modelId of ids) {
        const result = await addModel({
          providerId: provider.id,
          modelId,
          label: modelId,
          enabled: true,
        })
        if (!result.ok) {
          setBusy(false)
          setRemoteError(result.reason ?? `添加 ${modelId} 失败`)
          return
        }
        lastId = result.model?.id ?? lastId
      }
      setBusy(false)
      setRemotePicked(new Set())
      setRemoteIds((current) => (current ? current.filter((id) => !ids.includes(id)) : current))
      if (lastId) onSelect(lastId)
    })()
  }

  return (
    <div className="provider-models-block">
      <div className="model-config-head">
        <strong>模型</strong>
        <div className="models-box-head-actions">
          <span className="settings-row-note">{models.length} 个</span>
          <button
            type="button"
            className="btn ghost"
            disabled={remoteBusy || busy}
            onClick={fetchRemote}
          >
            {remoteBusy ? '拉取中…' : '从上游 /models'}
          </button>
        </div>
      </div>

      {models.length === 0 ? (
        <p className="settings-row-note provider-models-empty">暂无模型，请添加。</p>
      ) : (
        <ul className="provider-models">
          {models.map((model) => {
            const selected = selectedModelId === model.id
            return (
              <li
                key={model.id}
                className={selected ? 'provider-model-row on' : 'provider-model-row'}
              >
                <button
                  type="button"
                  className="provider-model"
                  onClick={() => {
                    onSelect(model.id)
                    onConfigure(model.id)
                  }}
                >
                  <span>
                    {model.label || model.modelId}
                    {activeModelId === model.id ? <i className="chip">默认</i> : null}
                    {!model.enabled ? <i className="chip">隐藏</i> : null}
                  </span>
                  <span className="settings-row-note">请求：{model.modelId}</span>
                </button>
                <div className="provider-model-actions">
                  <button type="button" className="btn ghost" onClick={() => onConfigure(model.id)}>
                    配置
                  </button>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={model.enabled}
                    aria-label={`对话中使用 ${model.label || model.modelId}`}
                    className={model.enabled ? 'switch on' : 'switch'}
                    title={model.enabled ? '对话页可选' : '对话页隐藏'}
                    onClick={() => void updateModel(model.id, { enabled: !model.enabled })}
                  >
                    <span />
                  </button>
                  {activeModelId !== model.id && model.enabled ? (
                    <button
                      type="button"
                      className="btn ghost"
                      onClick={() => void activateModel(model.id)}
                    >
                      默认
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="btn ghost"
                    onClick={() => {
                      if (!confirm(`删除模型「${model.label || model.modelId}」？`)) return
                      void removeModel(model.id)
                    }}
                  >
                    删除
                  </button>
                </div>
              </li>
            )
          })}
        </ul>
      )}

      {remoteIds ? (
        <div className="remote-models">
          {remoteError ? <p className="settings-row-note">{remoteError}</p> : null}
          {remoteIds.length > 0 ? (
            <>
              <ul className="remote-models-list">
                {remoteIds.map((id) => {
                  const checked = remotePicked.has(id)
                  return (
                    <li key={id}>
                      <label className={checked ? 'remote-model on' : 'remote-model'}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => {
                            setRemotePicked((current) => {
                              const next = new Set(current)
                              if (next.has(id)) next.delete(id)
                              else next.add(id)
                              return next
                            })
                          }}
                        />
                        <span>{id}</span>
                      </label>
                    </li>
                  )
                })}
              </ul>
              <div className="models-form-actions">
                <button
                  type="button"
                  className="btn ghost"
                  disabled={busy}
                  onClick={() => {
                    setRemoteIds(null)
                    setRemotePicked(new Set())
                    setRemoteError('')
                  }}
                >
                  收起
                </button>
                <button
                  type="button"
                  className="btn solid"
                  disabled={busy || remotePicked.size === 0}
                  onClick={addPickedRemote}
                >
                  {busy ? '添加中…' : `添加选中 (${remotePicked.size})`}
                </button>
              </div>
            </>
          ) : (
            <div className="models-form-actions">
              <button
                type="button"
                className="btn ghost"
                onClick={() => {
                  setRemoteIds(null)
                  setRemoteError('')
                }}
              >
                收起
              </button>
            </div>
          )}
        </div>
      ) : null}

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
          {error ? <p className="form-error">{error}</p> : null}
          <div className="models-form-actions">
            <button
              type="button"
              className="btn ghost"
              disabled={busy}
              onClick={() => {
                setAdding(false)
                setError('')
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
          增加模型
        </button>
      )}
    </div>
  )
}

/** 模型配置卡：请求 ID / 展示名 / 启用；保存后退出回列表 */
function ModelConfigSheet({
  provider,
  model,
  error,
  busy,
  onCancel,
  onSaved,
  onError,
  setBusy,
}: {
  provider: DesktopProvider
  model: DesktopModel
  error: string
  busy: boolean
  onCancel: () => void
  onSaved: () => void
  onError: (reason: string) => void
  setBusy: (value: boolean) => void
}) {
  const [requestId, setRequestId] = useState(model.modelId)
  const [displayName, setDisplayName] = useState(model.label)
  const [enabled, setEnabled] = useState(model.enabled)
  const [capabilities, setCapabilities] = useState<ModelCapabilities>(
    model.capabilities ?? DEFAULT_MODEL_CAPABILITIES,
  )

  useEffect(() => {
    setRequestId(model.modelId)
    setDisplayName(model.label)
    setEnabled(model.enabled)
    setCapabilities(model.capabilities ?? DEFAULT_MODEL_CAPABILITIES)
  }, [model.id, model.updatedAt, model.modelId, model.label, model.enabled, model.capabilities])

  const toggleCapability = (key: keyof ModelCapabilities) => {
    setCapabilities((current) => ({ ...current, [key]: !current[key] }))
  }

  const save = () => {
    setBusy(true)
    void updateModel(model.id, {
      modelId: requestId,
      label: displayName,
      enabled,
      capabilities,
    }).then((result) => {
      setBusy(false)
      if (!result.ok) {
        onError(result.reason ?? '保存失败')
        return
      }
      onSaved()
    })
  }

  return (
    <section className="settings-section">
      <div className="models-form-head">
        <div className="models-form-title">
          <ProviderIcon presetId={provider.presetId} name={provider.name} size={36} />
          <div>
            <h3>模型配置 · {model.label || model.modelId}</h3>
            <p className="settings-row-note">{provider.name}</p>
          </div>
        </div>
        <button type="button" className="btn ghost" onClick={onCancel}>
          返回
        </button>
      </div>

      <div className="models-box model-config-card">
        <Field label="请求模型 ID">
          <input
            className="theme-field wide"
            value={requestId}
            autoFocus
            onChange={(event) => setRequestId(event.target.value)}
          />
        </Field>
        <Field label="展示名称">
          <input
            className="theme-field wide"
            value={displayName}
            onChange={(event) => setDisplayName(event.target.value)}
          />
        </Field>
        <Field label="对话中可用">
          <button
            type="button"
            role="switch"
            aria-checked={enabled}
            className={enabled ? 'switch on' : 'switch'}
            onClick={() => setEnabled((value) => !value)}
          >
            <span />
          </button>
        </Field>
        <Field label="多模态能力">
          <div className="capability-toggles" role="group" aria-label="多模态能力">
            {MODEL_CAPABILITY_OPTIONS.map((option) => {
              const on = capabilities[option.key]
              return (
                <label
                  key={option.key}
                  className={on ? 'capability-option on' : 'capability-option'}
                >
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={() => toggleCapability(option.key)}
                  />
                  <span className="capability-option-copy">
                    <strong>{option.label}</strong>
                    <span>{option.note}</span>
                  </span>
                </label>
              )
            })}
          </div>
        </Field>
      </div>

      {error ? <p className="form-error">{error}</p> : null}
      <div className="models-form-actions">
        <button type="button" className="btn ghost" disabled={busy} onClick={onCancel}>
          取消
        </button>
        <button type="button" className="btn solid" disabled={busy} onClick={save}>
          {busy ? '保存中…' : '保存配置'}
        </button>
      </div>
    </section>
  )
}

/** 高级参数：默认折叠；保存后自动折叠并回到模型配置卡 */
function AdvancedConfigCard({
  provider,
  model,
  onOpenModelConfig,
}: {
  provider: DesktopProvider
  model: DesktopModel | null
  onOpenModelConfig: (modelId: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [temperature, setTemperature] = useState(
    typeof provider.temperature === 'number' ? String(provider.temperature) : '',
  )
  const [contextTokens, setContextTokens] = useState(
    model?.contextTokens != null ? String(model.contextTokens) : '',
  )
  const [compress, setCompress] = useState(
    model?.compressThresholdTokens != null ? String(model.compressThresholdTokens) : '',
  )
  const [maxOutput, setMaxOutput] = useState(
    model?.maxOutputTokens != null ? String(model.maxOutputTokens) : '',
  )
  const [reasoningEnabled, setReasoningEnabled] = useState(model?.reasoningEnabled ?? false)
  const [dialect, setDialect] = useState<ReasoningDialect>(model?.reasoningDialect ?? 'auto')
  const [supported, setSupported] = useState<ReasoningEffort[]>(
    model?.supportedReasoningEfforts ?? ['off'],
  )
  const [defaultEffort, setDefaultEffort] = useState<ReasoningEffort>(
    model?.defaultReasoningEffort ?? 'off',
  )
  const [effortMap, setEffortMap] = useState<DesktopModel['reasoningEffortMap']>(
    model?.reasoningEffortMap ?? {},
  )
  const [message, setMessage] = useState('')

  useEffect(() => {
    setTemperature(typeof provider.temperature === 'number' ? String(provider.temperature) : '')
  }, [provider.id, provider.updatedAt, provider.temperature])

  useEffect(() => {
    setContextTokens(model?.contextTokens != null ? String(model.contextTokens) : '')
    setCompress(model?.compressThresholdTokens != null ? String(model.compressThresholdTokens) : '')
    setMaxOutput(model?.maxOutputTokens != null ? String(model.maxOutputTokens) : '')
    setReasoningEnabled(model?.reasoningEnabled ?? false)
    setDialect(model?.reasoningDialect ?? 'auto')
    setSupported(model?.supportedReasoningEfforts ?? ['off'])
    setDefaultEffort(model?.defaultReasoningEffort ?? 'off')
    setEffortMap(model?.reasoningEffortMap ?? {})
    setMessage('')
  }, [model?.id, model?.updatedAt])

  const toggleSupported = (effort: ReasoningEffort) => {
    setSupported((current) => {
      if (current.includes(effort)) {
        const next = current.filter((item) => item !== effort)
        return next.length === 0 ? ['off'] : next
      }
      return [...current, effort]
    })
  }

  const finishSave = (modelId?: string) => {
    setOpen(false)
    setMessage('')
    if (modelId) onOpenModelConfig(modelId)
  }

  const saveAll = () => {
    setBusy(true)
    setMessage('')
    const tempTrim = temperature.trim()
    const tempValue =
      tempTrim === ''
        ? null
        : (() => {
            const n = Number(tempTrim)
            return Number.isFinite(n) ? n : null
          })()
    void updateProvider(provider.id, { temperature: tempValue }).then((providerResult) => {
      if (!providerResult.ok) {
        setBusy(false)
        setMessage(providerResult.reason ?? '提供商保存失败')
        return
      }
      if (!model) {
        setBusy(false)
        finishSave()
        return
      }
      const parsePositive = (raw: string, min: number): number | undefined => {
        const t = raw.trim()
        if (!t) return undefined
        const n = Number(t)
        if (!Number.isFinite(n) || n < min) return undefined
        return Math.floor(n)
      }
      const patch = {
        ...(parsePositive(contextTokens, 1024) !== undefined
          ? { contextTokens: parsePositive(contextTokens, 1024) }
          : {}),
        ...(parsePositive(compress, 512) !== undefined
          ? { compressThresholdTokens: parsePositive(compress, 512) }
          : {}),
        ...(parsePositive(maxOutput, 256) !== undefined
          ? { maxOutputTokens: parsePositive(maxOutput, 256) }
          : {}),
        reasoningEnabled,
        reasoningDialect: dialect,
        supportedReasoningEfforts: supported,
        defaultReasoningEffort: supported.includes(defaultEffort) ? defaultEffort : supported[0],
        reasoningEffortMap: effortMap,
      }
      void updateModel(model.id, patch).then((modelResult) => {
        setBusy(false)
        if (!modelResult.ok) {
          setMessage(modelResult.reason ?? '模型保存失败')
          return
        }
        finishSave(model.id)
      })
    })
  }

  const dialectNote = REASONING_DIALECT_OPTIONS.find((item) => item.value === dialect)?.note ?? ''
  const mapPreviewDialect = dialect === 'auto' ? 'openai_chat' : dialect
  const defaults = defaultEffortWireValues(mapPreviewDialect)

  return (
    <div className="model-config-card">
      <button
        type="button"
        className="advanced-toggle"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span>
          <strong>高级参数</strong>
          <span className="settings-row-note">
            {model
              ? `${model.label || model.modelId} · 上下文 / 推理映射`
              : '提供商采样 · 选中模型后可编辑高级参数'}
          </span>
        </span>
        <span className="advanced-chevron" data-open={open ? '1' : '0'}>
          ▾
        </span>
      </button>

      {open ? (
        <div className="advanced-body">
          <div className="model-config-section">
            <div className="model-config-head">
              <strong>提供商</strong>
              <span className="settings-row-note">{provider.name}</span>
            </div>
            <Field label="Temperature" note="采样温度 0–2；留空则不覆盖上游默认">
              <input
                className="theme-field"
                type="number"
                min={0}
                max={2}
                step={0.1}
                value={temperature}
                placeholder="留空"
                onChange={(event) => setTemperature(event.target.value)}
              />
            </Field>
          </div>

          <div className="model-config-section">
            <div className="model-config-head">
              <strong>模型高级参数</strong>
              <span className="settings-row-note">
                {model ? model.label || model.modelId : '未选中模型'}
              </span>
            </div>
            {!model ? (
              <p className="settings-row-note">请先在上方列表选中或添加模型。</p>
            ) : (
              <>
                <Field label="上下文窗口" note="tokens；留空不改">
                  <input
                    className="theme-field"
                    type="number"
                    min={1024}
                    step={1024}
                    value={contextTokens}
                    placeholder="留空"
                    onChange={(event) => setContextTokens(event.target.value)}
                  />
                </Field>
                <Field label="自动压缩阈值" note="超过此估算 tokens 时触发压缩；留空不改">
                  <input
                    className="theme-field"
                    type="number"
                    min={512}
                    step={1024}
                    value={compress}
                    placeholder="留空"
                    onChange={(event) => setCompress(event.target.value)}
                  />
                </Field>
                <Field label="最大输出 tokens" note="max_tokens / max_output_tokens；留空不改">
                  <input
                    className="theme-field"
                    type="number"
                    min={256}
                    step={256}
                    value={maxOutput}
                    placeholder="留空"
                    onChange={(event) => setMaxOutput(event.target.value)}
                  />
                </Field>
                <Field label="推理开关" note="关闭后不向上游传推理参数">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={reasoningEnabled}
                    className={reasoningEnabled ? 'switch on' : 'switch'}
                    onClick={() => setReasoningEnabled((value) => !value)}
                  >
                    <span />
                  </button>
                </Field>
                <Field label="推理方言" note={dialectNote}>
                  <ThemeSelect
                    value={dialect}
                    ariaLabel="推理方言"
                    options={REASONING_DIALECT_OPTIONS.map((item) => ({
                      value: item.value,
                      label: item.label,
                    }))}
                    onChange={(value) => setDialect(value as ReasoningDialect)}
                  />
                </Field>
                <Field label="支持的推理强度">
                  <div className="segmented" role="group" aria-label="支持的推理强度">
                    {REASONING_OPTIONS.map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        className={supported.includes(option.value) ? 'on' : undefined}
                        aria-pressed={supported.includes(option.value)}
                        disabled={!reasoningEnabled && option.value !== 'off'}
                        onClick={() => toggleSupported(option.value)}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                </Field>
                <Field label="默认推理强度">
                  <ThemeSelect
                    value={defaultEffort}
                    ariaLabel="默认推理强度"
                    options={REASONING_OPTIONS.filter((item) => supported.includes(item.value)).map(
                      (item) => ({ value: item.value, label: item.label }),
                    )}
                    onChange={(value) => setDefaultEffort(value as ReasoningEffort)}
                  />
                </Field>
                <div className="effort-map">
                  <div className="model-config-head">
                    <strong>强度对齐映射</strong>
                    <span className="settings-row-note">
                      UI → 上游取值；留空用方言默认
                      {dialect === 'auto' ? '（自动预览按 OpenAI Chat）' : ''}
                    </span>
                  </div>
                  {MAPPABLE_EFFORTS.map((effort: MappableEffort) => {
                    if (!supported.includes(effort)) return null
                    const placeholder = defaults[effort] ?? effort
                    return (
                      <Field
                        key={effort}
                        label={
                          REASONING_OPTIONS.find((item) => item.value === effort)?.label ?? effort
                        }
                        note={`默认 ${placeholder} · 当前生效 ${resolveEffortWireValue(mapPreviewDialect, effort, effortMap)}`}
                      >
                        <input
                          className="theme-field"
                          value={effortMap[effort] ?? ''}
                          placeholder={placeholder}
                          disabled={!reasoningEnabled}
                          onChange={(event) =>
                            setEffortMap((current) => ({
                              ...current,
                              [effort]: event.target.value,
                            }))
                          }
                        />
                      </Field>
                    )
                  })}
                </div>
              </>
            )}
          </div>
          <div className="models-form-actions">
            <button
              type="button"
              className="btn ghost"
              disabled={busy}
              onClick={() => {
                setOpen(false)
                if (model) onOpenModelConfig(model.id)
              }}
            >
              取消
            </button>
            <button type="button" className="btn solid" disabled={busy} onClick={saveAll}>
              {busy ? '保存中…' : '保存配置'}
            </button>
          </div>
          {message ? <p className="settings-row-note model-config-msg">{message}</p> : null}
        </div>
      ) : null}
    </div>
  )
}

/** 添加预设 / Custom / 编辑提供商：基础连接信息一次配齐 */
function ProviderSetupSheet({
  mode,
  presetId,
  provider,
  error,
  busy = false,
  onCancel,
  onSubmitPreset,
  onSubmitCustom,
  onSubmitEdit,
  onDelete,
}: {
  mode: 'add-preset' | 'add-custom' | 'edit'
  presetId?: string
  provider?: DesktopProvider
  error: string
  busy?: boolean
  onCancel: () => void
  onSubmitPreset?: (input: {
    presetId: string
    apiKey?: string
    name?: string
    baseUrl?: string
    modelId?: string
  }) => void
  onSubmitCustom?: (input: {
    name: string
    baseUrl: string
    apiKey?: string
    wireFormat: WireFormat
    authStrategy: AuthStrategy
    initialModelId?: string
  }) => void
  onSubmitEdit?: (patch: {
    name?: string
    baseUrl?: string
    apiKey?: string
    wireFormat?: WireFormat
    authStrategy?: AuthStrategy
  }) => void
  onDelete?: () => void
}) {
  const preset = presetId ? getPresetById(presetId) : undefined
  const [name, setName] = useState(
    mode === 'edit' ? (provider?.name ?? '') : mode === 'add-preset' ? (preset?.name ?? '') : '',
  )
  const [baseUrl, setBaseUrl] = useState(
    mode === 'edit'
      ? (provider?.baseUrl ?? '')
      : mode === 'add-preset'
        ? (preset?.baseUrl ?? '')
        : '',
  )
  const [apiKey, setApiKey] = useState(mode === 'edit' ? (provider?.apiKey ?? '') : '')
  const [modelId, setModelId] = useState(
    mode === 'add-preset' ? (preset?.defaultModel ?? '') : mode === 'add-custom' ? '' : '',
  )
  const [wireFormat, setWireFormat] = useState<WireFormat>(
    mode === 'edit'
      ? (provider?.wireFormat ?? 'openai_chat')
      : mode === 'add-preset'
        ? (preset?.wireFormat ?? 'openai_chat')
        : 'openai_chat',
  )
  const [authStrategy, setAuthStrategy] = useState<AuthStrategy>(
    mode === 'edit'
      ? (provider?.authStrategy ?? 'bearer')
      : mode === 'add-preset'
        ? (preset?.authStrategy ?? 'bearer')
        : 'bearer',
  )

  const title =
    mode === 'edit'
      ? `配置 · ${provider?.name ?? ''}`
      : mode === 'add-preset'
        ? `添加 · ${preset?.name ?? ''}`
        : 'Custom · DIY'

  if (mode === 'add-preset' && !preset) {
    return (
      <section className="settings-section">
        <p className="settings-row-note">预设不存在。</p>
        <button type="button" className="btn ghost" onClick={onCancel}>
          返回
        </button>
      </section>
    )
  }

  return (
    <section className="settings-section">
      <div className="models-form-head">
        <div className="models-form-title">
          <ProviderIcon
            presetId={mode === 'edit' ? provider?.presetId : preset?.id}
            name={mode === 'edit' ? provider?.name : (preset?.name ?? name)}
            size={36}
          />
          <div>
            <h3>{title}</h3>
          </div>
        </div>
        <button type="button" className="btn ghost" onClick={onCancel}>
          返回
        </button>
      </div>

      <div className="models-box">
        <Field label="显示名">
          <input
            className="theme-field wide"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field label="API Key">
          <input
            className="theme-field wide"
            type="password"
            autoFocus
            value={apiKey}
            placeholder="sk-…"
            onChange={(event) => setApiKey(event.target.value)}
          />
        </Field>
        <Field label="Base URL">
          <input
            className="theme-field wide"
            value={baseUrl}
            placeholder="https://api.example.com/v1"
            onChange={(event) => setBaseUrl(event.target.value)}
          />
        </Field>

        {mode === 'add-preset' ? (
          <Field label="默认模型 ID">
            <input
              className="theme-field wide"
              value={modelId}
              onChange={(event) => setModelId(event.target.value)}
            />
          </Field>
        ) : null}

        {mode === 'add-custom' || (mode === 'edit' && !provider?.presetId) ? (
          <>
            <Field label="接口协议">
              <ThemeSelect
                value={wireFormat}
                ariaLabel="接口协议"
                options={[...WIRE_OPTIONS]}
                onChange={(value) => {
                  const wire = value as WireFormat
                  setWireFormat(wire)
                  setAuthStrategy(wire === 'anthropic_messages' ? 'anthropic' : 'bearer')
                }}
              />
            </Field>
            <Field label="鉴权">
              <ThemeSelect
                value={authStrategy}
                ariaLabel="鉴权"
                options={[...AUTH_OPTIONS]}
                onChange={(value) => setAuthStrategy(value as AuthStrategy)}
              />
            </Field>
          </>
        ) : null}

        {mode === 'add-custom' ? (
          <Field label="模型 ID">
            <input
              className="theme-field wide"
              value={modelId}
              placeholder="gpt-4o-mini"
              onChange={(event) => setModelId(event.target.value)}
            />
          </Field>
        ) : null}

        {mode === 'add-preset' || (mode === 'edit' && provider?.presetId) ? (
          <p className="settings-row-note">
            {wireLabel(
              mode === 'edit'
                ? (provider?.wireFormat ?? wireFormat)
                : (preset?.wireFormat ?? wireFormat),
            )}
          </p>
        ) : null}
      </div>

      {error ? <p className="form-error">{error}</p> : null}
      <div className="models-form-actions">
        {mode === 'edit' && onDelete ? (
          <button type="button" className="btn ghost" disabled={busy} onClick={onDelete}>
            删除
          </button>
        ) : null}
        <button type="button" className="btn ghost" disabled={busy} onClick={onCancel}>
          取消
        </button>
        <button
          type="button"
          className="btn solid"
          disabled={busy}
          onClick={() => {
            if (mode === 'add-preset' && preset && onSubmitPreset) {
              onSubmitPreset({
                presetId: preset.id,
                apiKey,
                name: name.trim() || preset.name,
                baseUrl: baseUrl.trim() || preset.baseUrl,
                modelId: modelId.trim() || preset.defaultModel,
              })
              return
            }
            if (mode === 'add-custom' && onSubmitCustom) {
              onSubmitCustom({
                name,
                baseUrl,
                apiKey,
                wireFormat,
                authStrategy,
                initialModelId: modelId.trim() || undefined,
              })
              return
            }
            if (mode === 'edit' && onSubmitEdit) {
              onSubmitEdit({
                name,
                baseUrl,
                apiKey,
                ...(provider?.presetId ? {} : { wireFormat, authStrategy }),
              })
            }
          }}
        >
          {busy ? '处理中…' : mode === 'edit' ? '保存配置' : '添加'}
        </button>
      </div>
    </section>
  )
}

function Field({ label, note, children }: { label: string; note?: string; children: ReactNode }) {
  return (
    <div className="settings-row models-field">
      <div className="settings-row-copy">
        <span className="settings-row-label">{label}</span>
        {note ? <span className="settings-row-note">{note}</span> : null}
      </div>
      <div className="settings-row-control">{children}</div>
    </div>
  )
}
