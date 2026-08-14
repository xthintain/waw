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
import { SelectMenu } from '../ui/SelectMenu'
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
  const menuOptions = useMemo(
    () =>
      options.map((o) => ({
        value: o.model.id,
        label: o.model.label || o.model.modelId,
        description: o.model.label ? o.model.modelId : undefined,
        group: o.provider.name,
        icon: (
          <ProviderIcon
            name={o.provider.name}
            icon={o.preset?.icon}
            iconColor={o.preset?.iconColor}
            size={20}
          />
        ),
      })),
    [options],
  )

  return (
    <div className="flex flex-wrap items-center gap-3 border-b border-[var(--color-line)] bg-[var(--color-panel)]/80 px-4 py-2.5">
      <div className="flex min-w-[12rem] flex-1 items-center gap-2 text-sm">
        <span className="shrink-0 text-[var(--color-ink-muted)]">模型</span>
        <SelectMenu
          aria-label="选择模型"
          className="min-w-0 flex-1"
          value={selectedModelId}
          disabled={disabled || loading || options.length === 0}
          placeholder={loading ? '加载中…' : '未配置模型'}
          options={menuOptions}
          onChange={onModelChange}
          leading={
            selected ? (
              <ProviderIcon
                name={selected.provider.name}
                icon={selected.preset?.icon}
                iconColor={selected.preset?.iconColor}
                size={22}
              />
            ) : undefined
          }
        />
      </div>

      {loadError ? (
        <div className="flex items-center gap-2 text-xs text-red-600">
          <span className="max-w-[14rem] truncate" title={loadError}>
            模型列表加载失败
          </span>
          {onRetry ? (
            <button type="button" className="ui-btn-danger" onClick={onRetry}>
              重试
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="flex items-center gap-2">
        <span className="text-sm text-[var(--color-ink-muted)]">推理</span>
        <div className="ui-segment">
          {reasoningOptions.map((o) => (
            <button
              key={o.value}
              type="button"
              disabled={disabled}
              data-active={reasoningEffort === o.value}
              onClick={() => onReasoningChange(o.value)}
              className="ui-segment-item disabled:opacity-50"
            >
              {o.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
