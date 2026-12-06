import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  LlmHubSnapshot,
  LlmProviderPresetDto,
  LlmReasoningEffort,
  SessionRuntimeMeta,
} from '@waw/shared-types'
import { llmHubApi, sessionsApi } from '../services/api'
import { useAuthStore } from '../stores/auth.store'
import { useUiStore } from '../stores/ui.store'
import {
  pickInitialChatModel,
  reasoningOptionsForModel,
  type ChatModelOption,
} from '../lib/chat-llm-options'

const MODEL_STORAGE_KEY = 'waw.chat.modelId'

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
  /** 当前 hook 对应的会话；用 ref 以免 reload 因 sessionId 变化重跑。 */
  const currentSessionRef = useRef<string | null>(sessionId ?? null)
  currentSessionRef.current = sessionId ?? null
  /**
   * 会话自己的模型绑定（来自 memory_sync 的 sessionMeta）。
   * Hub 的 activeModelId 是全局指针，任何会话点选模型都会改它；reload 时若优先
   * 用它，会把本会话绑定覆盖成「最后一次全局选择」，run 消息再把它发给服务端。
   */
  const sessionBoundModelRef = useRef<{ sessionId: string; modelId: string } | null>(null)

  const applySessionMeta = useCallback((meta?: SessionRuntimeMeta, metaSessionId?: string) => {
    if (!meta) return
    const current = currentSessionRef.current
    // 迟到的旧会话 sync 不得改写当前会话的模型/推理选择。
    if (metaSessionId && metaSessionId !== current) return
    if (meta.activeModelId) {
      sessionBoundModelRef.current = {
        sessionId: metaSessionId ?? current ?? '',
        modelId: meta.activeModelId,
      }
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
      // 本会话绑定优先，其次服务端 activeModelId（仅作新会话/未绑定会话的默认），
      // 最后 sessionStorage 旧值与第一个可用模型。
      // 旧实现无条件优先 activeModelId：hub 全局指针一变（任何会话点选模型、模型
      // 目录刷新），本会话已绑定的模型就被覆盖，run 消息随后把它发给服务端。
      const bound = sessionBoundModelRef.current
      const sessionModelId =
        bound && bound.sessionId === (currentSessionRef.current ?? '') ? bound.modelId : null
      const initial = pickInitialChatModel({
        modelIds: s.models.map((m) => m.id),
        activeModelId: s.activeModelId,
        sessionModelId,
        storedModelId: sessionStorage.getItem(MODEL_STORAGE_KEY),
      })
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
      // 记录为用户在当前会话的显式选择，避免后续 reload 被全局 active 覆盖。
      sessionBoundModelRef.current = {
        sessionId: currentSessionRef.current ?? '',
        modelId: hubModelId,
      }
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
        sessionBoundModelRef.current = { sessionId: newSessionId, modelId: m.id }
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
      sessionBoundModelRef.current = { sessionId: newSessionId, modelId: model.id }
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
