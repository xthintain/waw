/**
 * `isModuleEnabled` — the question a caller asks before it ACTS.
 *
 * `moduleApi` keeps resolving after a module is switched off (the capability
 * stays registered), so a guard built on "the api is there" is always true. The
 * host's `/goal` route asked exactly that against a method nobody implemented:
 * the optional call returned `undefined`, `undefined === false` was false, and
 * the switch did nothing.
 */
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { kernelFeed } from '../src/feed/feed.js'
import type { AppConfig } from '../src/config/index.js'

async function feedWithModules(): Promise<ReturnType<typeof kernelFeed>> {
  const dir = await mkdtemp(join(tmpdir(), 'waw-feed-modules-'))
  const cfg: AppConfig = {
    stub: true,
    workspaceRoot: dir,
    configDir: dir,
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
  }
  return kernelFeed(cfg)
}

describe('feed module switches', () => {
  it('answers whether a module is enabled, and follows the switch', async () => {
    const feed = await feedWithModules()
    expect(feed.moduleApi('goal')).toBeTruthy()
    expect(feed.isModuleEnabled!('goal')).toBe(true)

    expect(feed.setModuleEnabled!('goal', false)).toMatchObject({ ok: true })
    // The api is still resolvable — that is why the flag has to be asked for.
    expect(feed.moduleApi('goal')).toBeTruthy()
    expect(feed.isModuleEnabled!('goal')).toBe(false)
    await feed.dispose!()
  })

  it('reports an unknown module as not enabled', async () => {
    const feed = await feedWithModules()
    expect(feed.isModuleEnabled!('no-such-module')).toBe(false)
    await feed.dispose!()
  })
})
