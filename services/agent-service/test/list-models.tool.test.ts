import { describe, expect, it, vi } from 'vitest'
import { createListModelsHandler } from '../src/business/tools/surface/list-models.tool'
import type { LlmHubService } from '../src/business/llm-hub/llm-hub.service'

const ctx = { requestId: 'req', signal: new AbortController().signal }

describe('llm::list_models', () => {
  it('返回 Hub id / 上游 modelId / 是否 active，不含密钥', async () => {
    const hub = {
      snapshot: vi.fn(async () => ({
        activeModelId: 'hub-1',
        providers: [
          {
            id: 'p1',
            name: 'northlab',
            baseUrl: 'http://x',
            wireFormat: 'openai_responses',
            authStrategy: 'bearer',
            temperature: 0.2,
            hasApiKey: true,
            createdAt: '',
            updatedAt: '',
          },
        ],
        models: [
          {
            id: 'hub-1',
            providerId: 'p1',
            modelId: 'gpt-5.5',
            label: 'GPT',
            active: true,
            contextTokens: 200000,
            compressThresholdTokens: 156000,
            supportedReasoningEfforts: ['off'],
            defaultReasoningEffort: 'off',
            createdAt: '',
            updatedAt: '',
          },
        ],
      })),
    } as unknown as LlmHubService
    const res = await createListModelsHandler(hub)({}, ctx)
    expect(res.isError).toBeFalsy()
    const body = JSON.parse(String(res.content[0]?.text))
    expect(body.activeModelId).toBe('hub-1')
    expect(body.models).toEqual([
      {
        id: 'hub-1',
        modelId: 'gpt-5.5',
        label: 'GPT',
        providerId: 'p1',
        providerName: 'northlab',
        active: true,
      },
    ])
    expect(JSON.stringify(body)).not.toMatch(/apiKey/i)
  })
})
