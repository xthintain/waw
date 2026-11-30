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
 * 模型页：当前默认模型 → 提供商 chips → 该提供商的模型列表。
 *
 * 提供商不再占一列：一屏能放下的数量（个位数）用 chips 表达更省空间，模型
 * 列表才是这一页的主体。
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

  // 点空白处关掉「更换」菜单——它是个浮层，和面板一样要能被点走。
  useEffect(() => {
    if (!switcherOpen) return
    const onDown = (event: PointerEvent) => {
      if (!switcherRef.current?.contains(event.target as Node)) setSwitcherOpen(false)
    }
    window.addEventListener('pointerdown', onDown)
    return () => window.removeEventListener('pointerdown', onDown)
  }, [switcherOpen])

  // Adding a provider is the moment the shell knows its endpoint and key, so it
  // probes once and imports everything hidden. The model created during install
  // stays enabled, and `importModels` enables a first model if the provider
  // somehow has none.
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
          setNote({ providerId: provider.id, text: '未能自动获取模型，可稍后点「从上游同步」' })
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
        <div className="models-head-copy">
          <h3>模型</h3>
        </div>
        <div className="models-head-actions">
          <span className="settings-row-note">
            {hub.providers.length} 个提供商 · {enabledCount} 个可用
            {availablePresetCount > 0 ? ` · ${availablePresetCount} 个预设未添加` : ''}
          </span>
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
        </div>
      </header>

      {activeModel ? (
        <div className="model-default-card">
          <div className="model-default-copy">
            <p className="model-default-label">
              <i className="dot on" /> 当前默认模型
            </p>
            <strong>{activeModel.label || activeModel.modelId}</strong>
            <p className="settings-row-note">
              {activeProvider?.name ?? '未知提供商'} · 上下文{' '}
              {formatTokens(activeModel.contextTokens)} · 输出{' '}
              {formatTokens(activeModel.maxOutputTokens)}
              {activeModel.reasoningEnabled ? ` · 推理 ${activeModel.defaultReasoningEffort}` : ''}
            </p>
          </div>
          <div className="model-default-switch" ref={switcherRef}>
            <button
              type="button"
              className="btn ghost"
              aria-haspopup="menu"
              aria-expanded={switcherOpen}
              onClick={() => setSwitcherOpen((open) => !open)}
            >
              更换 ▾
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
        </div>
      ) : (
        <p className="settings-row-note">尚未选择默认模型</p>
      )}

      {selectedProvider ? (
        <>
          <div className="provider-chips">
            <div className="provider-chip-row" role="tablist" aria-label="提供商">
              {hub.providers.map((provider) => (
                <button
                  key={provider.id}
                  type="button"
                  role="tab"
                  aria-selected={provider.id === selectedProvider.id}
                  className={
                    provider.id === selectedProvider.id ? 'provider-chip on' : 'provider-chip'
                  }
                  onClick={() => setSelectedProviderId(provider.id)}
                >
                  <ProviderIcon presetId={provider.presetId} name={provider.name} size={16} />
                  <span>{provider.name}</span>
                </button>
              ))}
            </div>
            <div className="provider-chip-actions">
              <button
                type="button"
                className="btn ghost"
                onClick={() => {
                  setError('')
                  setSheet({ kind: 'edit-provider', providerId: selectedProvider.id })
                }}
              >
                连接配置
              </button>
              <button
                type="button"
                className="btn ghost"
                disabled={busy}
                onClick={() => syncProvider(selectedProvider)}
              >
                {busy ? '同步中…' : '从上游同步'}
              </button>
            </div>
          </div>

          <p className="provider-meta-line">
            <span className="chip subtle">{wireLabel(selectedProvider.wireFormat)}</span>
            {selectedProvider.baseUrl ? <span>{selectedProvider.baseUrl}</span> : null}
            <span>·</span>
            <span>
              {selectedProvider.apiKey.trim()
                ? `密钥 ${maskApiKey(selectedProvider.apiKey)}`
                : '未配置密钥'}
            </span>
            <span>·</span>
            <span>
              {providerModels.filter((item) => item.enabled).length}/{providerModels.length} 可用
            </span>
          </p>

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
        </>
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
