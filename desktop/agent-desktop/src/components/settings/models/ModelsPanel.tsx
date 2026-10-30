import { useCallback, useMemo, useState } from 'react'
import { tuiProbeModels } from '../../../agent/tui-bridge'
import { PROVIDER_PRESETS, sortPresetsForCatalog } from '../../../llm/presets'
import {
  importModels,
  installCustom,
  installFromPreset,
  removeProvider,
  updateProvider,
  useLlmHub,
} from '../../../llm/store'
import type { DesktopProvider } from '../../../llm/types'
import { ProviderIcon } from '../ProviderIcon'
import { useElementWidth } from '../useElementWidth'
import { CatalogSheet } from './CatalogSheet'
import { ModelConfigSheet } from './ModelConfigSheet'
import { ProviderDetail } from './ProviderDetail'
import { ProviderRail } from './ProviderRail'
import { ProviderSetupSheet } from './ProviderSetupSheet'

type Sheet =
  | null
  | { kind: 'catalog' }
  | { kind: 'preset'; presetId: string }
  | { kind: 'custom' }
  | { kind: 'edit-provider'; providerId: string }
  | { kind: 'edit-model'; modelId: string }

/** 左栏供应商 / 右栏模型；窄容器时上下堆叠。 */
const NARROW_BREAKPOINT = 720

export function ModelsPanel() {
  const hub = useLlmHub()
  const [sheet, setSheet] = useState<Sheet>(null)
  const [selectedProviderId, setSelectedProviderId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ providerId: string; text: string } | null>(null)
  const { ref, width } = useElementWidth<HTMLDivElement>()
  const narrow = width < NARROW_BREAKPOINT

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
  const enabledCount = hub.models.filter((item) => item.enabled).length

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
          setNote({
            providerId: provider.id,
            text: '未能自动获取模型，可稍后点「从上游同步」',
          })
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
              ? `已自动导入 ${imported.added.length} 个模型（默认隐藏，在右栏按需启用）`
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
        onDelete={() => {
          if (!confirm(`删除「${provider.name}」及其模型？`)) return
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

  return (
    <section className="settings-section models-panel">
      <div className="models-head">
        <div>
          <h3>模型</h3>
          <p className="settings-row-note">
            {activeModel ? (
              <>
                当前默认：
                <i className="dot on" /> {activeModel.label || activeModel.modelId}
              </>
            ) : (
              '尚未选择默认模型'
            )}
          </p>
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
            添加提供商
          </button>
        </div>
      </div>

      <div className={narrow ? 'models-split narrow' : 'models-split'} ref={ref}>
        <ProviderRail
          providers={hub.providers}
          models={hub.models}
          activeModelId={hub.activeModelId}
          selectedId={selectedProvider?.id ?? null}
          onSelect={(providerId) => setSelectedProviderId(providerId)}
          onAdd={() => {
            setError('')
            setSheet({ kind: 'catalog' })
          }}
        />
        {selectedProvider ? (
          <ProviderDetail
            provider={selectedProvider}
            models={providerModels}
            activeModelId={hub.activeModelId}
            note={note?.providerId === selectedProvider.id ? note.text : null}
            onEditProvider={() => {
              setError('')
              setSheet({ kind: 'edit-provider', providerId: selectedProvider.id })
            }}
            onOpenModel={(modelId) => {
              setError('')
              setSheet({ kind: 'edit-model', modelId })
            }}
          />
        ) : (
          <div className="provider-detail-empty">
            <ProviderIcon name="Custom" size={40} />
            <p className="settings-row-note">
              还没有提供商。添加后会从上游自动导入模型，默认隐藏，按需在右栏启用。
            </p>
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
      </div>
    </section>
  )
}
