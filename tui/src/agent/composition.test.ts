import { describe, expect, it } from 'vitest'
import { createComposition } from './composition.js'
import type { AppConfig } from '../config/index.js'

const cfg: AppConfig = {
  stub: true,
  workspaceRoot: process.cwd(),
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
  shellPolicy: { whitelist: [], blacklist: ['del /s /q *'] },
}

describe('createComposition', () => {
  it('registers the 5 built-in tools', () => {
    const c = createComposition(cfg)
    const names = c.registry.list().map((t) => t.name)
    expect(names).toEqual(
      expect.arrayContaining([
        'shell::exec',
        'fs::read_file',
        'fs::write_file',
        'misc::echo',
        'misc::ask_human',
      ]),
    )
  })

  it('exposes the tools as OpenAI schema', () => {
    const c = createComposition(cfg)
    expect(c.toolsOpenAi().length).toBe(5)
  })

  it('runs a stub turn end to end', async () => {
    const c = createComposition(cfg)
    const ac = new AbortController()
    const types: string[] = []
    for await (const e of c.run({
      prompt: 'hi',
      signal: ac.signal,
      messages: [],
      onHtl: async () => 'no',
    })) {
      types.push(e.type)
    }
    expect(types[0]).toBe('state')
    expect(types[types.length - 1]).toBe('state')
  })
})
