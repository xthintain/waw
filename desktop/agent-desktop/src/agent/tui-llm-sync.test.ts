/**
 * Pure host-push rules. No live :5191 — the host enforces the same identity,
 * this only checks what the desktop is willing to send.
 */
import { describe, expect, it } from 'vitest'
import {
  buildHostLlmPatch,
  hostPushStamp,
  reasoningPushKey,
  sameHostPush,
  selectPushModel,
  type HostPushModel,
  type HostPushProvider,
} from './tui-llm-sync'

const UUID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'

const model: HostPushModel = {
  id: 'desktop-model-1',
  modelId: 'gpt-4o',
  providerId: UUID,
  contextTokens: 128_000,
  compressThresholdTokens: 100_000,
}

const provider: HostPushProvider = {
  id: UUID,
  baseUrl: 'http://127.0.0.1:15721/v1',
  apiKey: 'sk-real-key',
  wireFormat: 'openai_chat',
}

describe('buildHostLlmPatch', () => {
  it('sends provider only when the id is already in the host snapshot', () => {
    const known = buildHostLlmPatch({
      model: { ...model, providerId: 'claude' },
      provider: { ...provider, id: 'claude' },
      knownProviderIds: ['claude', 'claude-openai'],
    })
    expect(known.provider).toBe('claude')
    expect(known.baseUrl).toBe(provider.baseUrl)
    expect(known.wireFormat).toBe('openai_chat')

    const local = buildHostLlmPatch({
      model,
      provider,
      knownProviderIds: ['claude'],
    })
    expect(local).not.toHaveProperty('provider')
  })

  it('does not treat a previous push as current when wire or baseUrl changed', () => {
    const input = { model, provider, knownProviderIds: [] as readonly string[] }
    const first = hostPushStamp(input)
    const otherWire = hostPushStamp({
      ...input,
      provider: { ...provider, wireFormat: 'openai_responses' },
    })
    const otherUrl = hostPushStamp({
      ...input,
      provider: { ...provider, baseUrl: 'http://127.0.0.1:8000/v1' },
    })
    expect(sameHostPush(first, otherWire)).toBe(false)
    expect(sameHostPush(first, otherUrl)).toBe(false)
    expect(sameHostPush(first, hostPushStamp(input))).toBe(true)
  })

  it('rewrites a ccs-claude alias to anthropic_messages before sending', () => {
    const patch = buildHostLlmPatch({
      model: { ...model, modelId: 'ccs-claude-workbuddy--deepseek-v4.1-flash' },
      provider,
      knownProviderIds: [],
    })
    expect(patch.wireFormat).toBe('anthropic_messages')
    expect(patch.baseUrl).toBe(provider.baseUrl)
    expect(patch.model).toBe('ccs-claude-workbuddy--deepseek-v4.1-flash')
  })

  it('omits a placeholder api key', () => {
    for (const apiKey of ['', '  ', 'sk-xxxx', 'sk-XXX', 'abc••••def']) {
      const patch = buildHostLlmPatch({
        model,
        provider: { ...provider, apiKey },
        knownProviderIds: [],
      })
      expect(patch).not.toHaveProperty('apiKey')
    }
    expect(buildHostLlmPatch({ model, provider, knownProviderIds: [] }).apiKey).toBe('sk-real-key')
  })

  it('pushes the session-bound DesktopModel, not the hub pointer', () => {
    const bound = { id: 'bound-model', modelId: 'ccs-claude-x' }
    const active = { id: 'hub-pointer', modelId: 'gpt-4o' }
    const models = [active, bound]
    expect(selectPushModel(models, active.id, bound.id)?.id).toBe(bound.id)
    expect(selectPushModel(models, active.id, null)?.id).toBe(active.id)
    expect(selectPushModel(models, active.id, 'missing')?.id).toBe(active.id)
  })
})

describe('reasoningPushKey', () => {
  it('scopes the dedupe to the conversation, not the process', () => {
    // Two chats on the same tier must both be pushed: the host stores an effort
    // per session, so "already sent low" says nothing about the other chat.
    expect(reasoningPushKey('a', 'low')).not.toBe(reasoningPushKey('b', 'low'))
    expect(reasoningPushKey('a', 'low')).toBe(reasoningPushKey('a', 'low'))
    expect(reasoningPushKey(null, 'low')).not.toBe(reasoningPushKey('a', 'low'))
  })
})
