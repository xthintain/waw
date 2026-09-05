import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type {
  LlmHubSnapshot,
  LlmModelEntry,
  LlmProviderEntry,
  LlmProviderPresetDto,
} from '@waw/shared-types'
import { formatApiError, llmHubApi } from '../../services/api'
import { useUiStore } from '../../stores/ui.store'
import { AddModelForm } from './AddModelForm'
import { AddProviderModal } from './AddProviderModal'
import { EditProviderModal } from './EditProviderModal'
import { ModelConfigModal } from './ModelConfigModal'
import { formatModelMeta, presetVisual, WIRE_BADGE } from './modelHubConstants'
import { AccordionChevron } from '../ui/chrome'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { ProviderIcon } from './ProviderIcon'

type PendingDelete =
  { kind: 'provider'; provider: LlmProviderEntry } | { kind: 'model'; model: LlmModelEntry } | null

function HubOverlay({ children }: { children: ReactNode }) {
  if (typeof document === 'undefined') return children
  return createPortal(
    <div className="gemini-theme" style={{ position: 'relative', zIndex: 90 }}>
      {children}
    </div>,
    document.body,
  )
}

export function ModelsHub({ compact = false }: { compact?: boolean }) {
  const bumpLlmHub = useUiStore((s) => s.bumpLlmHub)
  const [snap, setSnap] = useState<LlmHubSnapshot | null>(null)
  const [presets, setPresets] = useState<LlmProviderPresetDto[]>([])
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [query, setQuery] = useState('')
  const [addOpen, setAddOpen] = useState(false)
  const [editProvider, setEditProvider] = useState<LlmProviderEntry | null>(null)
  const [editModel, setEditModel] = useState<LlmModelEntry | null>(null)
  const [addingModelFor, setAddingModelFor] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [remoteModels, setRemoteModels] = useState<Record<string, string[]>>({})
  const [healthHint, setHealthHint] = useState<Record<string, string>>({})
  const [pendingDelete, setPendingDelete] = useState<PendingDelete>(null)

  const reload = useCallback(async () => {
    setLoading(true)
    setErr(null)
    try {
      const [p, s] = await Promise.all([llmHubApi.listPresets(), llmHubApi.snapshot()])
      setPresets(p)
      setSnap(s)
    } catch (e) {
      setErr(formatApiError(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  const activeModel = snap?.models.find((m) => m.active)
  const activeProvider = activeModel
    ? snap?.providers.find((p) => p.id === activeModel.providerId)
    : undefined

  const activeVisual = useMemo(
    () =>
      activeProvider ? presetVisual(presets, activeProvider.presetId, activeProvider.name) : null,
    [activeProvider, presets],
  )

  const modelsByProvider = useMemo(() => {
    const map = new Map<string, LlmModelEntry[]>()
    for (const m of snap?.models ?? []) {
      const list = map.get(m.providerId) ?? []
      list.push(m)
      map.set(m.providerId, list)
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.modelId.localeCompare(b.modelId))
    }
    return map
  }, [snap?.models])

  const filteredProviders = useMemo(() => {
    const q = query.trim().toLowerCase()
    const providers = snap?.providers ?? []
    if (!q) return providers
    return providers.filter((p) => {
      if (p.name.toLowerCase().includes(q)) return true
      const models = modelsByProvider.get(p.id) ?? []
      return models.some(
        (m) => m.modelId.toLowerCase().includes(q) || (m.label?.toLowerCase().includes(q) ?? false),
      )
    })
  }, [snap?.providers, query, modelsByProvider])

  function filteredModels(providerId: string): LlmModelEntry[] {
    const q = query.trim().toLowerCase()
    const all = modelsByProvider.get(providerId) ?? []
    if (!q) return all
    const provider = snap?.providers.find((p) => p.id === providerId)
    if (provider?.name.toLowerCase().includes(q)) return all
    return all.filter(
      (m) => m.modelId.toLowerCase().includes(q) || (m.label?.toLowerCase().includes(q) ?? false),
    )
  }

  function isCollapsed(providerId: string): boolean {
    if (collapsed[providerId] !== undefined) return collapsed[providerId]
    const hasActive = (modelsByProvider.get(providerId) ?? []).some((m) => m.active)
    return !hasActive && (snap?.providers.length ?? 0) > 2
  }

  async function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(true)
    setErr(null)
    try {
      return await fn()
    } catch (e) {
      setErr(formatApiError(e))
      return undefined
    } finally {
      setBusy(false)
    }
  }

  const Overlay = compact ? HubOverlay : ({ children }: { children: ReactNode }) => children

  return (
    <div className={compact ? 'g-hub' : 'mx-auto max-w-3xl'}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        {compact ? (
          <p className="g-hub__lead">与工作区 Hub 同源，可在此改 Key、拉模型、配上下文。</p>
        ) : (
          <h2 className="text-xl font-semibold">模型</h2>
        )}
        <button
          type="button"
          disabled={busy}
          className={
            compact
              ? 'g-sheet__btn'
              : 'rounded bg-gray-900 px-3 py-1.5 text-sm text-white disabled:opacity-50'
          }
          onClick={() => setAddOpen(true)}
        >
          添加供应商
        </button>
      </div>

      {activeModel && activeProvider && (
        <div className="mb-4 flex items-center gap-3 rounded-lg border border-green-200 bg-green-50/70 px-4 py-3">
          <ProviderIcon
            name={activeProvider.name}
            icon={activeVisual?.icon}
            iconColor={activeVisual?.iconColor}
            size={36}
          />
          <div className="min-w-0 flex-1">
            <div className="truncate font-mono text-sm">
              {activeModel.label || activeModel.modelId}
            </div>
            <div className="truncate text-xs text-gray-500">{activeProvider.name}</div>
          </div>
          <span className="h-2 w-2 shrink-0 rounded-full bg-green-500" aria-label="当前使用" />
        </div>
      )}

      <input
        type="search"
        placeholder="搜索模型或供应商"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        className="ui-field mb-4"
      />

      {loading && <p className="text-sm text-gray-500">加载中…</p>}
      {err && <p className="mb-3 text-sm text-red-600">{err}</p>}

      {!loading && filteredProviders.length === 0 && (
        <p className="text-sm text-gray-500">暂无供应商</p>
      )}

      <div className="space-y-3">
        {filteredProviders.map((provider) => {
          const models = filteredModels(provider.id)
          const collapsedNow = isCollapsed(provider.id)
          const visual = presetVisual(presets, provider.presetId, provider.name)
          return (
            <section key={provider.id} className="ui-card overflow-hidden">
              <header className="flex items-start gap-3 px-4 py-3">
                <ProviderIcon
                  name={provider.name}
                  icon={visual.icon}
                  iconColor={visual.iconColor}
                  size={36}
                  className="mt-0.5"
                />
                <button
                  type="button"
                  className="ui-accordion-trigger min-w-0 flex-1 !items-start gap-2 py-0.5"
                  aria-expanded={!collapsedNow}
                  aria-label={collapsedNow ? '展开' : '收起'}
                  onClick={() => setCollapsed((c) => ({ ...c, [provider.id]: !collapsedNow }))}
                >
                  <div className="min-w-0 flex-1 text-left">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{provider.name}</span>
                      <span className="rounded-md bg-[var(--color-panel-deep)] px-1.5 py-0.5 text-xs text-gray-600">
                        {WIRE_BADGE[provider.wireFormat] ?? provider.wireFormat}
                      </span>
                      {!provider.hasApiKey && (
                        <span className="text-xs text-amber-600">未配置 Key</span>
                      )}
                    </div>
                    <div className="mt-0.5 truncate text-xs text-gray-400">{provider.baseUrl}</div>
                  </div>
                  <AccordionChevron expanded={!collapsedNow} className="mt-1 text-gray-400" />
                </button>
                <div className="flex shrink-0 gap-1">
                  <button
                    type="button"
                    disabled={busy}
                    className="ui-btn-ghost !px-2 !py-1 text-xs"
                    title="检查上游健康"
                    onClick={() =>
                      void run(async () => {
                        const r = await llmHubApi.probeProviderHealth(provider.id)
                        const tip = r.ok
                          ? `健康 · ${r.latencyMs}ms${r.endpoint ? ` · ${r.endpoint}` : ''}`
                          : `${r.status}${r.detail ? ` · ${r.detail}` : ''} · ${r.latencyMs}ms`
                        setHealthHint((h) => ({ ...h, [provider.id]: tip }))
                      })
                    }
                  >
                    健康
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    className="ui-btn-ghost !px-2 !py-1 text-xs"
                    title="从上游拉取模型列表"
                    onClick={() =>
                      void run(async () => {
                        const r = await llmHubApi.probeProviderModels(provider.id)
                        if (!r.ok) {
                          setErr(r.error ?? '拉取模型失败')
                          return
                        }
                        setRemoteModels((m) => ({
                          ...m,
                          [provider.id]: r.models.map((x) => x.id),
                        }))
                        setAddingModelFor(provider.id)
                        setCollapsed((c) => ({ ...c, [provider.id]: false }))
                        setHealthHint((h) => ({
                          ...h,
                          [provider.id]: `已拉取 ${r.models.length} 个模型 · ${r.latencyMs}ms`,
                        }))
                      })
                    }
                  >
                    拉模型
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    className="ui-btn-ghost !px-2 !py-1 text-xs"
                    onClick={() => setEditProvider(provider)}
                  >
                    编辑
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    className="ui-btn-danger !px-2 !py-1 text-xs"
                    onClick={() => setPendingDelete({ kind: 'provider', provider })}
                  >
                    删除
                  </button>
                </div>
              </header>
              {healthHint[provider.id] && (
                <div className="border-t border-[var(--color-line)] px-4 py-1.5 text-xs text-gray-500">
                  {healthHint[provider.id]}
                </div>
              )}

              {!collapsedNow && (
                <div className="ui-accordion-panel px-4 py-2">
                  {models.length === 0 ? (
                    <p className="py-2 text-xs text-gray-400">暂无模型</p>
                  ) : (
                    <ul className="divide-y divide-[var(--color-line)]">
                      {models.map((model) => (
                        <li key={model.id} className="flex items-center gap-3 py-2">
                          <input
                            type="radio"
                            name="active-model"
                            checked={model.active}
                            disabled={busy}
                            onChange={() =>
                              void run(async () => {
                                await llmHubApi.activateModel(model.id)
                                await reload()
                                bumpLlmHub()
                              })
                            }
                            className="shrink-0"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-mono text-sm">
                              {model.label ? (
                                <>
                                  {model.label}
                                  <span className="ml-2 text-xs text-gray-400">
                                    {model.modelId}
                                  </span>
                                </>
                              ) : (
                                model.modelId
                              )}
                            </div>
                            <div className="mt-0.5 text-xs text-gray-400">
                              {formatModelMeta(model)}
                            </div>
                          </div>
                          {model.active && (
                            <span className="shrink-0 text-xs text-green-700">当前</span>
                          )}
                          <button
                            type="button"
                            disabled={busy}
                            className="shrink-0 text-xs text-orange-700 hover:underline"
                            onClick={() => setEditModel(model)}
                          >
                            配置
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            className="shrink-0 text-xs text-gray-400 hover:text-red-600"
                            onClick={() => setPendingDelete({ kind: 'model', model })}
                          >
                            删除
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}

                  {addingModelFor === provider.id ? (
                    <AddModelForm
                      busy={busy}
                      suggestions={remoteModels[provider.id]}
                      onCancel={() => setAddingModelFor(null)}
                      onSubmit={(modelId) =>
                        run(async () => {
                          await llmHubApi.addModel({ providerId: provider.id, modelId })
                          setAddingModelFor(null)
                          await reload()
                        })
                      }
                    />
                  ) : (
                    <button
                      type="button"
                      disabled={busy}
                      className="mt-2 text-xs text-orange-700 hover:underline"
                      onClick={() => setAddingModelFor(provider.id)}
                    >
                      + 添加模型
                    </button>
                  )}
                </div>
              )}
            </section>
          )
        })}
      </div>

      {addOpen && (
        <Overlay>
          <AddProviderModal
            presets={presets}
            busy={busy}
            onClose={() => setAddOpen(false)}
            onPreset={async (presetId, apiKey, name, modelId, baseUrl) => {
              const ok = await run(async () => {
                await llmHubApi.installFromPreset({
                  presetId,
                  apiKey,
                  name,
                  modelId,
                  baseUrl,
                })
                setAddOpen(false)
                await reload()
              })
              return ok !== undefined
            }}
            onCustom={async (body) => {
              const ok = await run(async () => {
                await llmHubApi.installProvider(body)
                setAddOpen(false)
                await reload()
              })
              return ok !== undefined
            }}
          />
        </Overlay>
      )}

      {editModel && (
        <Overlay>
          <ModelConfigModal
            model={editModel}
            busy={busy}
            onClose={() => setEditModel(null)}
            onSave={async (body) => {
              const ok = await run(async () => {
                await llmHubApi.updateModel(editModel.id, body)
                setEditModel(null)
                await reload()
                bumpLlmHub()
              })
              return ok !== undefined
            }}
          />
        </Overlay>
      )}

      {editProvider && (
        <Overlay>
          <EditProviderModal
            provider={editProvider}
            busy={busy}
            onClose={() => setEditProvider(null)}
            onSave={async (body) => {
              const ok = await run(async () => {
                await llmHubApi.updateProvider(editProvider.id, body)
                setEditProvider(null)
                await reload()
                bumpLlmHub()
              })
              return ok !== undefined
            }}
          />
        </Overlay>
      )}

      {pendingDelete ? (
        <Overlay>
          <ConfirmDialog
            open={pendingDelete.kind === 'provider'}
            title="删除供应商"
            message={
              pendingDelete.kind === 'provider'
                ? `删除供应商「${pendingDelete.provider.name}」及其全部模型？`
                : ''
            }
            confirmLabel="删除"
            danger
            onCancel={() => setPendingDelete(null)}
            onConfirm={() => {
              if (pendingDelete.kind !== 'provider') return
              const id = pendingDelete.provider.id
              setPendingDelete(null)
              void run(async () => {
                await llmHubApi.removeProvider(id)
                await reload()
                bumpLlmHub()
              })
            }}
          />
          <ConfirmDialog
            open={pendingDelete.kind === 'model'}
            title="删除模型"
            message={
              pendingDelete.kind === 'model' ? `删除模型 ${pendingDelete.model.modelId}？` : ''
            }
            confirmLabel="删除"
            danger
            onCancel={() => setPendingDelete(null)}
            onConfirm={() => {
              if (pendingDelete.kind !== 'model') return
              const id = pendingDelete.model.id
              setPendingDelete(null)
              void run(async () => {
                await llmHubApi.removeModel(id)
                await reload()
                bumpLlmHub()
              })
            }}
          />
        </Overlay>
      ) : null}
    </div>
  )
}
