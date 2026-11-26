import { describe, expect, it } from 'vitest'
import { WireFormatMismatchError, type LlmStreamItem, type LlmWireFormat } from '@waw/llm-compat'
import { resolveLlm, resolveWireFormat } from './llm.js'
import { LlmUnconfiguredError } from './llm-unconfigured.js'
import type { AppConfig } from '../config/index.js'

const base: AppConfig = {
  workspaceRoot: 'D:/ws',
  configDir: 'D:/cfg',
  skillsDir: 'D:/cfg/skills',
  llm: {
    apiKey: undefined,
    baseUrl: undefined,
    model: 'gpt-4o-mini',
    wireFormat: 'openai_chat',
    temperature: 0.7,
    reasoningEffort: 'off',
    contextTokens: 128_000,
  },
  shellPolicy: { whitelist: [], blacklist: [] },
  toolBlacklist: [],
  tasks: { foregroundMs: 120_000, maxMs: 1_800_000 },
  plugins: { storePath: '/tmp/plugins.json', autoLoad: [], servers: [], disabledPlugins: [] },
}

describe('resolveWireFormat (ported from the agent-service LLM hub)', () => {
  it('infers Anthropic from the base URL whatever the config says', () => {
    const cfg: AppConfig = {
      ...base,
      llm: { ...base.llm, baseUrl: 'https://api.example.com/anthropic', wireFormat: 'openai_chat' },
    }
    expect(resolveWireFormat(cfg)).toBe('anthropic_messages')
  })

  it('trusts an explicit value on a plain OpenAI-style URL', () => {
    const cfg: AppConfig = {
      ...base,
      llm: { ...base.llm, baseUrl: 'http://192.168.0.1:8000/v1', wireFormat: 'openai_responses' },
    }
    expect(resolveWireFormat(cfg)).toBe('openai_responses')
  })

  it('falls back to openai_chat when nothing is configured', () => {
    expect(resolveWireFormat(base)).toBe('openai_chat')
  })

  it('serves a ccs-claude alias on anthropic_messages even when config says openai_chat', () => {
    const cfg: AppConfig = {
      ...base,
      llm: {
        ...base.llm,
        model: 'ccs-claude-workbuddy--deepseek-v4.1-flash',
        baseUrl: 'http://127.0.0.1:15721/v1',
        wireFormat: 'openai_chat',
      },
    }
    expect(resolveWireFormat(cfg)).toBe('anthropic_messages')
  })
})

describe('resolveLlm — protocol auto-adaptation', () => {
  const withKey: AppConfig = {
    ...base,
    llm: { ...base.llm, apiKey: 'k', wireFormat: 'openai_chat' },
  }
  const signal = () => new AbortController().signal
  const messages = [{ role: 'user' as const, content: 'hi' }]

  it('retries with the counterpart protocol instead of an empty turn', async () => {
    const tried: LlmWireFormat[] = []
    const p = resolveLlm(withKey, undefined, {
      stream: async function* (opts: { profile?: { wireFormat?: LlmWireFormat } }) {
        const wire = opts.profile?.wireFormat ?? 'openai_chat'
        tried.push(wire)
        if (wire === 'openai_chat') {
          throw new WireFormatMismatchError('openai_chat', 'openai_responses', 'response.created')
        }
        yield { type: 'text', text: '你好' }
      } as never,
    })
    const items: LlmStreamItem[] = []
    for await (const it of p.stream(messages, signal())) items.push(it)
    expect(items).toEqual([{ type: 'text', text: '你好' }])
    expect(tried).toEqual(['openai_chat', 'openai_responses'])
    // …and the winner is remembered, so later turns do not pay for the miss.
    expect(p.wireFormat?.()).toBe('openai_responses')
    for await (const _it of p.stream(messages, signal())) void _it
    expect(tried).toEqual(['openai_chat', 'openai_responses', 'openai_responses'])
  })

  it('does not retry once output was produced (no duplicated answers)', async () => {
    let calls = 0
    const p = resolveLlm(withKey, undefined, {
      stream: async function* () {
        calls += 1
        yield { type: 'text', text: '前半段' }
        throw new WireFormatMismatchError('openai_chat', 'openai_responses', 'late')
      } as never,
    })
    const items: string[] = []
    await expect(async () => {
      for await (const it of p.stream(messages, signal())) items.push(it.type)
    }).rejects.toThrow(WireFormatMismatchError)
    expect(items).toEqual(['text'])
    expect(calls).toBe(1)
  })
})

describe('a config without an API key', () => {
  const signal = () => new AbortController().signal

  it('resolves to a provider that refuses the first request with the fix', async () => {
    const p = resolveLlm({ ...base, llm: { ...base.llm, model: 'some/model' } })
    await expect(async () => {
      for await (const _ of p.stream([{ role: 'user', content: 'hi' }], signal())) {
        /* the stream throws before yielding */
      }
    }).rejects.toThrow(LlmUnconfiguredError)
    await expect(async () => {
      for await (const _ of p.stream([{ role: 'user', content: 'hi' }], signal())) {
        /* again, to read the message */
      }
    }).rejects.toThrow(/API Key/)
  })

  it('starts using the real provider as soon as a key is applied (no restart)', async () => {
    // The key is read at resolution, never cached on the config: the SAME object
    // that just refused now builds the real provider. `deps.stream` keeps this
    // off the network.
    const cfg: AppConfig = { ...base, llm: { ...base.llm } }
    const stream = async function* () {
      yield { type: 'text' as const, text: 'ok' }
    }
    await expect(async () => {
      for await (const _ of resolveLlm(cfg).stream([{ role: 'user', content: 'hi' }], signal())) {
        /* nothing */
      }
    }).rejects.toBeInstanceOf(LlmUnconfiguredError)

    cfg.llm.apiKey = 'sk-test'
    const types: string[] = []
    for await (const item of resolveLlm(cfg, undefined, { stream }).stream(
      [{ role: 'user', content: 'hi' }],
      signal(),
    )) {
      types.push(item.type)
    }
    expect(types).toEqual(['text'])
  })
})
