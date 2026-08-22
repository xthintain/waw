import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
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
import { useUiStore } from '../../stores/ui.store'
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
  const llmHubEpoch = useUiStore((s) => s.llmHubEpoch)
  const [snap, setSnap] = useState<LlmHubSnapshot | null>(null)
  const [presets, setPresets] = useState<LlmProviderPresetDto[]>([])
  const [selectedModelId, setSelectedModelId] = useState<string>('')
  const [reasoningEffort, setReasoningEffort] = useState<LlmReasoningEffort>('off')
  const [supportedReasoning, setSupportedReasoning] = useState<LlmReasoningEffort[] | undefined>()
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  /** 用户在本会话点选过推理强度，或会话 meta 与模型 default 不同 → 钉住，不随 Hub 默认漂移 */
  const sessionPinnedReasoning = useRef(false)

  const applySessionMeta = useCallback((meta?: SessionRuntimeMeta) => {
    if (!meta) return
    if (meta.activeModelId) {
      setSelectedModelId(meta.activeModelId)
      sessionStorage.setItem(MODEL_STORAGE_KEY, meta.activeModelId)
    }
    if (meta.reasoningEffort != null && meta.defaultReasoningEffort != null) {
      sessionPinnedReasoning.current = meta.reasoningEffort !== meta.defaultReasoningEffort
    } else if (meta.reasoningEffort != null && meta.defaultReasoningEffort == null) {
      sessionPinnedReasoning.current = true
    } else {
      sessionPinnedReasoning.current = false
    }

    const effort =
      meta.reasoningEffort ?? meta.defaultReasoningEffort ?? ('off' as LlmReasoningEffort)
    setReasoningEffort(effort)
    setSupportedReasoning((prev) => {
      const fromMeta = meta.supportedReasoningEfforts
      if (fromMeta && fromMeta.length > 1) return fromMeta
      return prev
    })
  }, [])

  useEffect(() => {
    const model = snap?.models.find((m) => m.id === selectedModelId)
    if (!model) return
    setSupportedReasoning(model.supportedReasoningEfforts)
    setReasoningEffort((cur) => {
      if (sessionPinnedReasoning.current) {
        return model.supportedReasoningEfforts.includes(cur) ? cur : model.defaultReasoningEffort
      }
      return model.defaultReasoningEffort
    })
  }, [selectedModelId, snap?.models])

  const reload = useCallback(async () => {
    if (!token) {
      setLoading(false)
      return
    }
    setLoading(true)
    setLoadError(null)
    try {
      await ensureFreshAccessToken()
      const s = await llmHubApi.snapshot()
      const p = await llmHubApi.listPresets().catch(() => [] as LlmProviderPresetDto[])
      setPresets(p)
      setSnap(s)
      // 优先服务端 activeModelId（用户设置的当前模型），sessionStorage 仅作旧值回退，
      // 避免被历史会话缓存的模型 id 覆盖（导致 contextTokens/limitTokens 用错模型显示）。
      const stored = sessionStorage.getItem(MODEL_STORAGE_KEY)
      const initial =
        s.activeModelId ??
        (stored && s.models.some((m) => m.id === stored) ? stored : null) ??
        s.models[0]?.id ??
        ''
      setSelectedModelId(initial)
      const model = s.models.find((m) => m.id === initial)
      if (model && !sessionPinnedReasoning.current) {
        setReasoningEffort(model.defaultReasoningEffort)
        setSupportedReasoning(model.supportedReasoningEfforts)
      } else if (model) {
        setSupportedReasoning(model.supportedReasoningEfforts)
        setReasoningEffort((cur) =>
          model.supportedReasoningEfforts.includes(cur) ? cur : model.defaultReasoningEffort,
        )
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
  }, [reload, llmHubEpoch])

  useEffect(() => {
    if (sessionId && sessionId !== 'new') return
    sessionPinnedReasoning.current = false
    const model = snap?.models.find((m) => m.id === selectedModelId)
    if (model) setReasoningEffort(model.defaultReasoningEffort)
  }, [sessionId, selectedModelId, snap?.models])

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

  const selected = useMemo(
    () => options.find((o) => o.model.id === selectedModelId),
    [options, selectedModelId],
  )

  const selectModel = useCallback(
    async (hubModelId: string) => {
      setSelectedModelId(hubModelId)
      sessionStorage.setItem(MODEL_STORAGE_KEY, hubModelId)
      const model = snap?.models.find((m) => m.id === hubModelId)
      sessionPinnedReasoning.current = false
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
      sessionPinnedReasoning.current = true
      setReasoningEffort(effort)
      if (sessionId && sessionId !== 'new') {
        void sessionsApi.updateMeta(sessionId, { reasoningEffort: effort })
      }
    },
    [sessionId],
  )

  /** 新建会话后写入模型默认推理强度，与 Hub 配置对齐 */
  const seedSessionFromHub = useCallback(
    async (newSessionId: string) => {
      const model =
        snap?.models.find((m) => m.id === selectedModelId) ??
        snap?.models.find((m) => m.id === snap.activeModelId)
      if (!model) {
        const s = await llmHubApi.snapshot()
        setSnap(s)
        const m =
          s.models.find(
            (x) => x.id === selectedModelId || x.id === sessionStorage.getItem(MODEL_STORAGE_KEY),
          ) ??
          s.models.find((x) => x.id === s.activeModelId) ??
          s.models[0]
        if (!m) return
        sessionPinnedReasoning.current = false
        setSelectedModelId(m.id)
        setReasoningEffort(m.defaultReasoningEffort)
        sessionStorage.setItem(MODEL_STORAGE_KEY, m.id)
        await sessionsApi.updateMeta(newSessionId, {
          activeModelId: m.id,
          reasoningEffort: m.defaultReasoningEffort,
        })
        return
      }
      sessionPinnedReasoning.current = false
      setReasoningEffort(model.defaultReasoningEffort)
      setSelectedModelId(model.id)
      sessionStorage.setItem(MODEL_STORAGE_KEY, model.id)
      await sessionsApi.updateMeta(newSessionId, {
        activeModelId: model.id,
        reasoningEffort: model.defaultReasoningEffort,
      })
    },
    [snap, selectedModelId],
  )

  const reasoningOptions = useMemo(
    () => reasoningOptionsForModel(selected?.model.supportedReasoningEfforts ?? supportedReasoning),
    [selected?.model.supportedReasoningEfforts, supportedReasoning],
  )

  return useMemo(
    () => ({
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
      seedSessionFromHub,
    }),
    [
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
      seedSessionFromHub,
    ],
  )
}

export const ChatModelControls = memo(ChatModelControlsImpl)

// memo：props 引用不变时不重渲染（避免 ChatPage 流式高频重渲染连带刷新模型 UI）
function ChatModelControlsImpl({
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
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
      <div className="flex min-w-[11rem] flex-1 items-center gap-2 text-xs">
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
                size={18}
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
