import { log, resolve } from './llm-hub-utils'
// LLM 探活：单模型 chat 探活、批量探活、供应商模型/健康检查与入库前连接测试。
import type { LlmHubRepository } from './llm-hub-repository'
import type { StoredLlmModel, StoredLlmProvider } from './llm-hub-repository'

export interface LlmProbeHost {
  bootstrap(): Promise<void>
  repo: LlmHubRepository
  toProfile(stored: StoredLlmProvider, modelId: string, model?: StoredLlmModel): LlmProviderProfile
}
// LlmHubService：供应商与模型分表，PostgreSQL 持久化（JSON 仅测试/迁移）。
import {
  prepareMessagesForWire,
  probeProviderHealth,
  probeRemoteModels,
  streamWithProfile,
  wireFormatSupported,
  type LlmProviderProfile,
  type ProbeHealthResult,
  type ProbeModelsResult,
} from '@waw/llm-compat'
import { type LlmProbeChatBatchResult, type LlmProbeChatResult } from '@waw/shared-types'
export async function probeModelChat(
  host: LlmProbeHost,
  hubModelId: string,
): Promise<LlmProbeChatResult> {
  await host.bootstrap()
  const model = await resolve(host.repo.findModelById(hubModelId))
  if (!model) throw new Error(`model not found: ${hubModelId}`)
  const provider = await resolve(host.repo.findProviderById(model.providerId))
  if (!provider) throw new Error('provider not found')
  const profile = host.toProfile(provider, model.modelId, model)
  if (!wireFormatSupported(profile.wireFormat)) {
    return disableAfterProbeFail(host, model, {
      ok: false,
      status: 'unreachable',
      modelId: model.modelId,
      hubModelId,
      latencyMs: 0,
      detail: `unsupported wire format: ${profile.wireFormat}`,
    })
  }

  const started = Date.now()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 20_000)
  let preview = ''
  try {
    const messages = prepareMessagesForWire([{ role: 'user', content: 'Reply with exactly: OK' }])
    for await (const item of streamWithProfile({
      profile,
      messages,
      signal: controller.signal,
      reasoningEffort: 'off',
    })) {
      if (item.type === 'text' || item.type === 'thinking') {
        preview += item.text
        if (preview.trim().length > 0) {
          controller.abort()
          break
        }
      }
    }
  } catch (err) {
    // 主动 abort 以截断流时，若已有预览仍算成功
    if (!preview.trim()) {
      const detail = err instanceof Error ? err.message : String(err)
      const latencyMs = Date.now() - started
      log.warn(
        { hubModelId, modelId: model.modelId, latencyMs, detail, event: 'llm.probe-chat.fail' },
        'model probe-chat failed',
      )
      clearTimeout(timer)
      return disableAfterProbeFail(host, model, {
        ok: false,
        status: 'unreachable',
        modelId: model.modelId,
        hubModelId,
        latencyMs,
        detail,
      })
    }
  } finally {
    clearTimeout(timer)
  }

  const latencyMs = Date.now() - started
  if (!preview.trim()) {
    return disableAfterProbeFail(host, model, {
      ok: false,
      status: 'unreachable',
      modelId: model.modelId,
      hubModelId,
      latencyMs,
      detail: 'empty response',
    })
  }
  log.info(
    { hubModelId, modelId: model.modelId, latencyMs, event: 'llm.probe-chat.ok' },
    'model probe-chat ok',
  )
  return {
    ok: true,
    status: 'healthy',
    modelId: model.modelId,
    hubModelId,
    latencyMs,
    preview: preview.trim().slice(0, 80),
  }
}

/** 批量探活全部已配置模型；失败者禁用。 */
export async function probeAllModelsChat(host: LlmProbeHost): Promise<LlmProbeChatBatchResult> {
  await host.bootstrap()
  const data = await resolve(host.repo.load())
  const results: LlmProbeChatResult[] = []
  const disabledIds: string[] = []
  for (const model of data.models) {
    const result = await probeModelChat(host, model.id)
    results.push(result)
    if (result.disabled) disabledIds.push(model.id)
  }
  return { results, disabledIds }
}

async function disableAfterProbeFail(
  host: LlmProbeHost,
  model: StoredLlmModel,
  result: LlmProbeChatResult,
): Promise<LlmProbeChatResult> {
  if (model.enabled) {
    const updated: StoredLlmModel = {
      ...model,
      enabled: false,
      updatedAt: new Date().toISOString(),
    }
    await resolve(host.repo.upsertModel(updated))
    log.info(
      { id: model.id, modelId: model.modelId, event: 'llm.probe-chat.disable' },
      'disabled model after probe-chat failure',
    )
    return { ...result, disabled: true }
  }
  return { ...result, disabled: false }
}

export async function probeProviderModels(
  host: LlmProbeHost,
  providerId: string,
): Promise<ProbeModelsResult> {
  await host.bootstrap()
  const provider = await resolve(host.repo.findProviderById(providerId))
  if (!provider) throw new Error(`provider not found: ${providerId}`)
  return probeRemoteModels({
    baseUrl: provider.baseUrl,
    apiKey: provider.apiKey,
    authStrategy: provider.authStrategy,
    wireFormat: provider.wireFormat,
  })
}

export async function probeProviderHealthCheck(
  host: LlmProbeHost,
  providerId: string,
): Promise<ProbeHealthResult> {
  await host.bootstrap()
  const provider = await resolve(host.repo.findProviderById(providerId))
  if (!provider) throw new Error(`provider not found: ${providerId}`)
  return probeProviderHealth({
    baseUrl: provider.baseUrl,
    apiKey: provider.apiKey,
    authStrategy: provider.authStrategy,
    wireFormat: provider.wireFormat,
  })
}

/** 未入库探测（添加供应商前用自定义 baseUrl） */
export async function probeConnection(
  _host: LlmProbeHost,
  input: {
    baseUrl: string
    apiKey?: string
    authStrategy?: import('@waw/shared-types').LlmAuthStrategy
    wireFormat?: import('@waw/shared-types').LlmWireFormat
  },
): Promise<{ models: ProbeModelsResult; health: ProbeHealthResult }> {
  const base = {
    baseUrl: input.baseUrl,
    apiKey: input.apiKey,
    authStrategy: input.authStrategy ?? 'bearer',
    wireFormat: input.wireFormat ?? 'openai_chat',
  }
  const [models, health] = await Promise.all([probeRemoteModels(base), probeProviderHealth(base)])
  return { models, health }
}
