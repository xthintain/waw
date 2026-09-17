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
  plugins: { storePath: '/tmp/plugins.json', autoLoad: [], servers: [] },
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

  it('exposes the built-in tools as OpenAI schema', () => {
    const c = createComposition(cfg)
    const names = c.toolsOpenAi().map((t) => t.function.name)
    // The 5 built-ins the kernel has always had…
    for (const n of [
      'shell::exec',
      'fs::read_file',
      'fs::write_file',
      'misc::echo',
      'misc::ask_human',
    ]) {
      expect(names, n).toContain(n)
    }
    // …plus the two that reach the EXTERNAL catalogue. They are built-in because
    // reaching an external tool must not itself require one.
    expect(names).toContain('tool::search')
    expect(names).toContain('tool::load')
    expect(names).toHaveLength(7)
  })

  it('advertises no external tools until one is loaded', () => {
    // The context budget the search/load split exists to protect.
    const c = createComposition(cfg)
    expect(c.toolsOpenAi().map((t) => t.function.name)).not.toContain('anything_external')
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
