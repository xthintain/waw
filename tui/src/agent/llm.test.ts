import { describe, expect, it } from 'vitest'
import { resolveLlm } from './llm.js'
import { createStubLlm } from './stub-llm.js'
import type { AppConfig } from '../config/index.js'

const base: AppConfig = {
  stub: true,
  workspaceRoot: 'D:/ws',
  configDir: 'D:/cfg',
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
}

describe('resolveLlm', () => {
  it('returns a provider when no apiKey (stub)', () => {
    expect(resolveLlm(base)).toBeDefined()
    expect(resolveLlm({ ...base, stub: true })).toBeDefined()
  })
})

describe('createStubLlm', () => {
  it('emits a tool_call echo on the first call and text on the second', async () => {
    const p = createStubLlm()
    const ac = new AbortController()
    const first: string[] = []
    for await (const item of p.stream([{ role: 'user', content: 'hello' }], ac.signal)) {
      first.push(item.type)
    }
    expect(first).toEqual(['thinking', 'text', 'tool_call'])

    const second: string[] = []
    for await (const item of p.stream(
      [
        { role: 'user', content: 'hello' },
        { role: 'assistant', content: '', tool_calls: [] },
        { role: 'tool', tool_call_id: 'stub-1', content: 'echo: hello' },
      ],
      ac.signal,
    )) {
      second.push(item.type)
    }
    expect(second).toEqual(['text'])
  })
})
