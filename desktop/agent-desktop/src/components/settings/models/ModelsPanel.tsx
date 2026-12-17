import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { tuiProbeModels } from '../../../agent/tui-host-api'
import { confirmRequest } from '../../../lib/dialog-request'
import { formatTokens } from '../../../llm/format'
import { PROVIDER_PRESETS, sortPresetsForCatalog, wireLabel } from '../../../llm/presets'
import {
  activateModel,
  importModels,
  installCustom,
  installFromPreset,
  maskApiKey,
  removeProvider,
  updateProvider,
  useLlmHub,
} from '../../../llm/store'
import type { DesktopProvider } from '../../../llm/types'
import { ProviderIcon } from '../ProviderIcon'
import { CatalogSheet } from './CatalogSheet'
import { ModelConfigSheet } from './ModelConfigSheet'
import { ModelList } from './ModelList'
import { ProviderSetupSheet } from './ProviderSetupSheet'

type Sheet =
  | null
  | { kind: 'catalog' }
  | { kind: 'preset'; presetId: string }
  | { kind: 'custom' }
  | { kind: 'edit-provider'; providerId: string }
  | { kind: 'edit-model'; modelId: string }

/**
 * 模型页：开放式排版（顶部默认模型 → 1px 发丝线双栏：左提供商目录 / 右模型列表）。
 * 去除嵌套圆角框体与分段胶囊 bar，保留全部管理、同步、排序与配置能力。
 */
export function ModelsPanel() {
  const hub = useLlmHub()
  const [sheet, setSheet] = useState<Sheet>(null)
  const [selectedProviderId, setSelectedProviderId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ providerId: string; text: string } | null>(null)
  const [switcherOpen, setSwitcherOpen] = useState(false)
  const switcherRef = useRef<HTMLDivElement>(null)

  const installedPresetIds = useMemo(
    () => new Set(hub.providers.map((item) => item.presetId).filter(Boolean) as string[]),
    [hub.providers],
  )
  const availablePresetCount = useMemo(
    () =>
      sortPresetsForCatalog(PROVIDER_PRESETS.filter((preset) => !installedPresetIds.has(preset.id)))
        .length,
    [installedPresetIds],
  )

  const selectedProvider =
    hub.providers.find((item) => item.id === selectedProviderId) ?? hub.providers[0] ?? null
  const providerModels = useMemo(
    () =>
      selectedProvider ? hub.models.filter((item) => item.providerId === selectedProvider.id) : [],
    [hub.models, selectedProvider],
  )
  const activeModel = hub.models.find((item) => item.id === hub.activeModelId) ?? null
  const activeProvider = activeModel
    ? (hub.providers.find((item) => item.id === activeModel.providerId) ?? null)
    : null
  const enabledCount = hub.models.filter((item) => item.enabled).length

  useEffect(() => {
    if (!switcherOpen) return
    const onDown = (event: PointerEvent) => {
      if (!switcherRef.current?.contains(event.target as Node)) setSwitcherOpen(false)
    }
    window.addEventListener('pointerdown', onDown)
    return () => window.removeEventListener('pointerdown', onDown)
  }, [switcherOpen])

  const autoImport = useCallback((provider: DesktopProvider) => {
    setNote({ providerId: provider.id, text: '正在从上游获取模型…' })
    void tuiProbeModels({
      baseUrl: provider.baseUrl,
      apiKey: provider.apiKey,
      wireFormat: provider.wireFormat,
      authStrategy: provider.authStrategy,
    })
      .then(async (result) => {
        if (!result.ok) {
          setNote({ providerId: provider.id, text: '未能自动获取模型，可稍后点「上游同步」' })
          return
        }
        const ids = result.models.map((item) => item.id)
        if (ids.length === 0) {
          setNote({ providerId: provider.id, text: '上游未返回模型，可手动添加' })
          return
        }
        const imported = await importModels(provider.id, ids)
        setNote({
          providerId: provider.id,
          text:
            imported.added.length > 0
              ? `已自动导入 ${imported.added.length} 个模型（默认隐藏，按需启用）`
              : '上游模型均已在本地',
        })
      })
      .catch((probeError) => {
        setNote({
          providerId: provider.id,
          text: `未能自动获取模型：${probeError instanceof Error ? probeError.message : '未知错误'}`,
        })
      })
  }, [])

  const syncProvider = useCallback((provider: DesktopProvider) => {
    setBusy(true)
    setNote({ providerId: provider.id, text: '正在从上游同步…' })
    void tuiProbeModels({
      baseUrl: provider.baseUrl,
      apiKey: provider.apiKey,
      wireFormat: provider.wireFormat,
      authStrategy: provider.authStrategy,
    })
      .then(async (result) => {
        if (!result.ok) {
          setBusy(false)
          setNote({
            providerId: provider.id,
            text: `同步失败：${result.error ?? '无法获取上游模型'}`,
          })
          return
        }
        const ids = result.models.map((item) => item.id)
        if (ids.length === 0) {
          setBusy(false)
          setNote({ providerId: provider.id, text: '上游返回空列表' })
          return
        }
        const imported = await importModels(provider.id, ids)
        setBusy(false)
        const removedNote =
          imported.removed.length > 0 ? ` · 已清理 ${imported.removed.length} 个上游已下架模型` : ''
        setNote({
          providerId: provider.id,
          text:
            imported.added.length > 0
              ? `新导入 ${imported.added.length} 个（默认隐藏）· 已存在 ${imported.duplicated.length} 个${removedNote}`
              : `上游 ${ids.length} 个模型均已在本地${removedNote}`,
        })
      })
      .catch((syncError) => {
        setBusy(false)
        setNote({
          providerId: provider.id,
          text: `同步失败：${syncError instanceof Error ? syncError.message : '未知错误'}`,
        })
      })
  }, [])

  if (sheet?.kind === 'catalog') {
    return (
      <CatalogSheet
        installedIds={installedPresetIds}
        onCancel={() => setSheet(null)}
        onPick={(presetId) => {
          setError('')
          setSheet({ kind: 'preset', presetId })
        }}
        onCustom={() => {
          setError('')
          setSheet({ kind: 'custom' })
        }}
      />
    )
  }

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
            if (!result.ok || !result.provider) {
              setError(result.reason ?? '添加失败')
              return
            }
            setError('')
            setSelectedProviderId(result.provider.id)
            setSheet(null)
            autoImport(result.provider)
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
          void (async () => {
            const result = await installCustom(input)
            if (!result.ok || !result.provider) {
              setBusy(false)
              setError(result.reason ?? '添加失败')
              return
            }
            if (input.extraModelIds?.length) {
              await importModels(result.provider.id, input.extraModelIds)
            }
            setBusy(false)
            setError('')
            setSelectedProviderId(result.provider.id)
            setSheet(null)
            autoImport(result.provider)
          })()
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
        onDelete={async () => {
          if (
            !(await confirmRequest({
              title: '删除提供商',
              body: `「${provider.name}」及其模型将被删除。`,
              confirmLabel: '删除',
              danger: true,
            }))
          )
            return
          setBusy(true)
          void removeProvider(provider.id).then(() => {
            setBusy(false)
            setSelectedProviderId(null)
            setNote(null)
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
          setSheet(null)
        }}
        onError={(reason) => setError(reason)}
        setBusy={setBusy}
      />
    )
  }

  const switchable = hub.models.filter((item) => item.enabled)

  return (
    <section className="settings-section models-panel">
      <header className="models-head">
        <div className="models-head-inline">
          <h3>模型</h3>
          <span className="settings-row-note">
            {hub.providers.length} 个提供商 · {enabledCount} 个可用
            {availablePresetCount > 0 ? ` · ${availablePresetCount} 个预设待接入` : ''}
          </span>
        </div>
        <button
          type="button"
          className="btn solid"
          onClick={() => {
            setError('')
            setSheet({ kind: 'catalog' })
          }}
        >
          + 添加提供商
        </button>
      </header>

      <div className="model-default-strip">
        {activeModel ? (
          <>
            <div className="model-default-copy">
              <p className="model-default-eyebrow">
                <i className="dot on" />
                <span className="model-default-tag">当前默认模型</span>
                <span className="model-default-meta">
                  · {activeProvider?.name ?? '未知提供商'} · 上下文{' '}
                  {formatTokens(activeModel.contextTokens)} · 输出{' '}
                  {formatTokens(activeModel.maxOutputTokens)}
                  {activeModel.reasoningEnabled
                    ? ` · 推理 ${activeModel.defaultReasoningEffort}`
                    : ''}
                </span>
              </p>
              <strong className="model-default-name">
                {activeModel.label || activeModel.modelId}
              </strong>
            </div>
            <div className="model-default-switch" ref={switcherRef}>
              <button
                type="button"
                className="text-action accent"
                aria-haspopup="menu"
                aria-expanded={switcherOpen}
                onClick={() => setSwitcherOpen((open) => !open)}
              >
                更换默认模型 ▾
              </button>
              {switcherOpen ? (
                <ul className="model-switch-menu" role="menu">
                  {switchable.length === 0 ? (
                    <li className="settings-row-note">没有可用模型</li>
                  ) : (
                    switchable.map((item) => (
                      <li key={item.id}>
                        <button
                          type="button"
                          role="menuitemradio"
                          aria-checked={item.id === activeModel.id}
                          className={item.id === activeModel.id ? 'on' : undefined}
                          onClick={() => {
                            void activateModel(item.id)
                            setSwitcherOpen(false)
                          }}
                        >
                          <span>{item.label || item.modelId}</span>
                          <span className="model-switch-menu-meta">
                            {hub.providers.find((p) => p.id === item.providerId)?.name ?? ''}
                          </span>
                        </button>
                      </li>
                    ))
                  )}
                </ul>
              ) : null}
            </div>
          </>
        ) : (
          <p className="settings-row-note">尚未选择默认模型</p>
        )}
      </div>

      {selectedProvider ? (
        <div className="models-split">
          <aside className="provider-rail" aria-label="提供商">
            <p className="models-rail-title">提供商</p>
            <div className="provider-rail-list" role="tablist" aria-label="提供商列表">
              {hub.providers.map((provider) => {
                const list = hub.models.filter((item) => item.providerId === provider.id)
                const onCount = list.filter((item) => item.enabled).length
                const hasKey = Boolean(provider.apiKey.trim())
                const selected = provider.id === selectedProvider.id
                return (
                  <button
                    key={provider.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    className={selected ? 'provider-rail-item on' : 'provider-rail-item'}
                    onClick={() => setSelectedProviderId(provider.id)}
                  >
                    <span className="provider-rail-top">
                      <i className={hasKey ? 'dot on' : 'dot warn'} aria-hidden />
                      <strong className="provider-rail-name">{provider.name}</strong>
                      <span className="provider-rail-count">
                        {onCount}/{list.length}
                      </span>
                    </span>
                    <span className={hasKey ? 'provider-rail-sub' : 'provider-rail-sub warn'}>
                      {hasKey ? wireLabel(provider.wireFormat) : '未配置密钥'}
                    </span>
                  </button>
                )
              })}
            </div>
            {availablePresetCount > 0 ? (
              <button
                type="button"
                className="text-action accent provider-rail-more"
                onClick={() => {
                  setError('')
                  setSheet({ kind: 'catalog' })
                }}
              >
                + 浏览 {availablePresetCount} 个预设提供商
              </button>
            ) : null}
          </aside>

          <div className="models-main">
            <div className="provider-inline-head">
              <div className="provider-inline-meta">
                <strong>{selectedProvider.name}</strong>
                {selectedProvider.baseUrl ? (
                  <code className="provider-inline-url">{selectedProvider.baseUrl}</code>
                ) : null}
                <span className="provider-inline-sep">
                  · {wireLabel(selectedProvider.wireFormat)} ·{' '}
                  {selectedProvider.apiKey.trim()
                    ? maskApiKey(selectedProvider.apiKey)
                    : '未配置密钥'}
                </span>
              </div>
              <div className="provider-inline-actions">
                <button
                  type="button"
                  className="text-action"
                  onClick={() => {
                    setError('')
                    setSheet({ kind: 'edit-provider', providerId: selectedProvider.id })
                  }}
                >
                  连接配置
                </button>
                <button
                  type="button"
                  className="text-action accent"
                  disabled={busy}
                  onClick={() => syncProvider(selectedProvider)}
                >
                  {busy ? '同步中…' : '↻ 上游同步'}
                </button>
              </div>
            </div>

            {note?.providerId === selectedProvider.id ? (
              <p className="settings-row-note provider-note">{note.text}</p>
            ) : null}

            <ModelList
              provider={selectedProvider}
              models={providerModels}
              activeModelId={hub.activeModelId}
              onOpenModel={(modelId) => {
                setError('')
                setSheet({ kind: 'edit-model', modelId })
              }}
            />
          </div>
        </div>
      ) : (
        <div className="provider-empty">
          <ProviderIcon name="Custom" size={40} />
          <p className="settings-row-note">还没有提供商。</p>
          <button
            type="button"
            className="btn solid"
            onClick={() => {
              setError('')
              setSheet({ kind: 'catalog' })
            }}
          >
            添加提供商
          </button>
        </div>
      )}
    </section>
  )
}
