import { useCallback, useEffect, useMemo, useState } from 'react'
import type {
  LlmHubSnapshot,
  LlmModelEntry,
  LlmProviderEntry,
  LlmProviderPresetDto,
  LlmReasoningEffort,
  SessionRuntimeMeta,
} from '@waw/shared-types'
import { llmHubApi, sessionsApi } from '../../services/api'
import { useAuthStore } from '../../stores/auth.store'
import { ProviderIcon } from '../models/ProviderIcon'
import { reasoningOptionsForModel } from './ChatStatusBar'

const MODEL_STORAGE_KEY = 'waw.chat.modelId'

export interface ChatModelOption {
  model: LlmModelEntry
  provider: LlmProviderEntry
  preset?: LlmProviderPresetDto
}

export function useChatLlmControls(sessionId?: string | null) {
  const token = useAuthStore((s) => s.token)
  const ensureFreshAccessToken = useAuthStore((s) => s.ensureFreshAccessToken)
  const [snap, setSnap] = useState<LlmHubSnapshot | null>(null)
  const [presets, setPresets] = useState<LlmProviderPresetDto[]>([])
  const [selectedModelId, setSelectedModelId] = useState<string>('')
  const [reasoningEffort, setReasoningEffort] = useState<LlmReasoningEffort>('off')
  const [supportedReasoning, setSupportedReasoning] = useState<LlmReasoningEffort[] | undefined>()
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)

  const applySessionMeta = useCallback((meta?: SessionRuntimeMeta) => {
    if (!meta) return
    if (meta.activeModelId) {
      setSelectedModelId(meta.activeModelId)
      sessionStorage.setItem(MODEL_STORAGE_KEY, meta.activeModelId)
    }
    const effort =
      meta.reasoningEffort ?? meta.defaultReasoningEffort ?? ('off' as LlmReasoningEffort)
    setReasoningEffort(effort)
    setSupportedReasoning(meta.supportedReasoningEfforts)
  }, [])

  const reload = useCallback(async () => {
    if (!token) {
      setLoading(false)
      return
    }
    setLoading(true)
    setLoadError(null)
    try {
      await ensureFreshAccessToken()
      // presets 失败不应拖垮模型列表
      const s = await llmHubApi.snapshot()
      const p = await llmHubApi.listPresets().catch(() => [] as LlmProviderPresetDto[])
      setPresets(p)
      setSnap(s)
      const stored = sessionStorage.getItem(MODEL_STORAGE_KEY)
      const initial =
        (stored && s.models.some((m) => m.id === stored) ? stored : null) ??
        s.activeModelId ??
        s.models[0]?.id ??
        ''
      setSelectedModelId(initial)
      const model = s.models.find((m) => m.id === initial)
      if (model) {
        setReasoningEffort(model.defaultReasoningEffort)
        setSupportedReasoning(model.supportedReasoningEfforts)
      }
    } catch (err) {
      setSnap(null)
      setLoadError(err instanceof Error ? err.message : '加载模型失败')
    } finally {
      setLoading(false)
    }
  }, [token, ensureFreshAccessToken])

  useEffect(() => {
    void reload()
  }, [reload])

  const options = useMemo((): ChatModelOption[] => {
    if (!snap) return []
    const providerMap = new Map(snap.providers.map((p) => [p.id, p]))
    const presetMap = new Map(presets.map((p) => [p.id, p]))
    const out: ChatModelOption[] = []
    for (const model of snap.models) {
      const provider = providerMap.get(model.providerId)
      if (!provider) {
        out.push({
          model,
          provider: {
            id: model.providerId,
            name: '未知供应商',
            baseUrl: '',
            wireFormat: 'openai_chat',
            authStrategy: 'bearer',
            temperature: 0.2,
            hasApiKey: false,
            createdAt: model.createdAt,
            updatedAt: model.updatedAt,
          },
        })
        continue
      }
      const preset = provider.presetId ? presetMap.get(provider.presetId) : undefined
      out.push({ model, provider, preset })
    }
    return out
  }, [snap, presets])

  const selected = options.find((o) => o.model.id === selectedModelId)

  const selectModel = useCallback(
    async (hubModelId: string) => {
      setSelectedModelId(hubModelId)
      sessionStorage.setItem(MODEL_STORAGE_KEY, hubModelId)
      const model = snap?.models.find((m) => m.id === hubModelId)
      if (model) {
        setReasoningEffort(model.defaultReasoningEffort)
        setSupportedReasoning(model.supportedReasoningEfforts)
      }
      if (sessionId && sessionId !== 'new') {
        void sessionsApi.updateMeta(sessionId, {
          activeModelId: hubModelId,
          reasoningEffort: model?.defaultReasoningEffort,
        })
      }
      try {
        await llmHubApi.activateModel(hubModelId)
        setSnap((prev) =>
          prev
            ? {
                ...prev,
                activeModelId: hubModelId,
                models: prev.models.map((m) => ({ ...m, active: m.id === hubModelId })),
              }
            : prev,
        )
      } catch {
        // run 消息仍带 modelId
      }
    },
    [sessionId, snap?.models],
  )

  const selectReasoning = useCallback(
    (effort: LlmReasoningEffort) => {
      setReasoningEffort(effort)
      if (sessionId && sessionId !== 'new') {
        void sessionsApi.updateMeta(sessionId, { reasoningEffort: effort })
      }
    },
    [sessionId],
  )

  const reasoningOptions = useMemo(
    () => reasoningOptionsForModel(supportedReasoning ?? selected?.model.supportedReasoningEfforts),
    [supportedReasoning, selected?.model.supportedReasoningEfforts],
  )

  return {
    loading,
    loadError,
    options,
    selected,
    selectedModelId,
    reasoningEffort,
    reasoningOptions,
    selectModel,
    selectReasoning,
    reload,
    applySessionMeta,
  }
}

export function ChatModelControls({
  loading,
  loadError,
  options,
  selected,
  selectedModelId,
  reasoningEffort,
  reasoningOptions,
  onModelChange,
  onReasoningChange,
  onRetry,
  disabled,
}: {
  loading: boolean
  loadError?: string | null
  options: ChatModelOption[]
  selected?: ChatModelOption
  selectedModelId: string
  reasoningEffort: LlmReasoningEffort
  reasoningOptions: { value: LlmReasoningEffort; label: string }[]
  onModelChange: (id: string) => void
  onReasoningChange: (effort: LlmReasoningEffort) => void
  onRetry?: () => void
  disabled?: boolean
}) {
  return (
    <div className="flex flex-wrap items-center gap-3 border-b bg-gray-50/80 px-4 py-2.5">
      <label className="flex min-w-[12rem] flex-1 items-center gap-2 text-sm">
        <span className="shrink-0 text-gray-500">模型</span>
        <div className="relative min-w-0 flex-1">
          {selected && (
            <div className="pointer-events-none absolute inset-y-0 left-2 flex items-center">
              <ProviderIcon
                name={selected.provider.name}
                icon={selected.preset?.icon}
                iconColor={selected.preset?.iconColor}
                size={22}
              />
            </div>
          )}
          <select
            value={selectedModelId}
            disabled={disabled || loading || options.length === 0}
            onChange={(e) => onModelChange(e.target.value)}
            className="w-full appearance-none truncate rounded-lg border border-gray-200 bg-white py-2 pr-8 pl-9 text-sm shadow-sm outline-none focus:border-gray-400 focus:ring-2 focus:ring-gray-200/80 disabled:opacity-50"
          >
            {options.length === 0 ? (
              <option value="">{loading ? '加载中…' : '未配置模型'}</option>
            ) : (
              options
                .reduce<Array<{ providerName: string; items: ChatModelOption[] }>>(
                  (groups, opt) => {
                    const last = groups[groups.length - 1]
                    if (last && last.providerName === opt.provider.name) {
                      last.items.push(opt)
                    } else {
                      groups.push({ providerName: opt.provider.name, items: [opt] })
                    }
                    return groups
                  },
                  [],
                )
                .map((g) => (
                  <optgroup key={g.providerName} label={g.providerName}>
                    {g.items.map((o) => (
                      <option key={o.model.id} value={o.model.id}>
                        {o.model.label ? `${o.model.label} (${o.model.modelId})` : o.model.modelId}
                      </option>
                    ))}
                  </optgroup>
                ))
            )}
          </select>
          <span className="pointer-events-none absolute inset-y-0 right-2 flex items-center text-gray-400">
            ▾
          </span>
        </div>
      </label>

      {loadError ? (
        <div className="flex items-center gap-2 text-xs text-red-600">
          <span className="max-w-[14rem] truncate" title={loadError}>
            模型列表加载失败
          </span>
          {onRetry ? (
            <button
              type="button"
              className="rounded border border-red-200 bg-white px-2 py-1 text-red-700 hover:bg-red-50"
              onClick={onRetry}
            >
              重试
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="flex items-center gap-2">
        <span className="text-sm text-gray-500">推理</span>
        <div className="inline-flex rounded-lg bg-gray-200/80 p-0.5">
          {reasoningOptions.map((o) => (
            <button
              key={o.value}
              type="button"
              disabled={disabled}
              onClick={() => onReasoningChange(o.value)}
              className={
                reasoningEffort === o.value
                  ? 'rounded-md bg-white px-2.5 py-1.5 text-xs font-medium text-gray-900 shadow-sm'
                  : 'rounded-md px-2.5 py-1.5 text-xs text-gray-600 hover:text-gray-900 disabled:opacity-50'
              }
            >
              {o.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
