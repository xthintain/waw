/**
 * Desktop pushes land on the row whose endpoint already matches.
 * They must not stamp model/baseUrl/wire onto whichever row happens to be active.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadConfig, repairPersistedProviders } from '../src/config/index.js'
import { kernelFeed } from '../src/feed/feed.js'

const ALIAS = 'ccs-claude-workbuddy--deepseek-v4.1-flash'
const CCS = 'http://127.0.0.1:15721/v1'
const ENV_KEYS = [
  'WAW_LLM_MODEL',
  'WAW_LLM_BASE_URL',
  'WAW_LLM_API_KEY',
  'WAW_LLM_WIRE_FORMAT',
] as const

type Row = {
  id: string
  baseUrl: string
  wireFormat: string
  model?: string
  apiKey?: string
  label?: string
}

function writeCatalogue(
  active: string,
  providers: Row[],
  extra: Record<string, unknown> = {},
): string {
  const root = join(process.cwd(), 'node_modules', '.waw-config-test')
  mkdirSync(root, { recursive: true })
  const dir = mkdtempSync(join(root, 'cfg-'))
  writeFileSync(
    join(dir, 'config.json'),
    JSON.stringify({ llm: { active, providers, contextTokens: 128_000, ...extra }, stub: true }),
  )
  return dir
}

function readLlm(dir: string): {
  active?: string
  model?: string
  baseUrl?: string
  wireFormat?: string
  apiKey?: string
  reasoningDialect?: string
  providers?: Row[]
} {
  return JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')).llm
}

const feeds: Array<{ cancel: () => void }> = []
const savedEnv = new Map<string, string | undefined>()

function isolateEnv(dir: string): void {
  if (!savedEnv.has('TUI_CONFIG_DIR')) savedEnv.set('TUI_CONFIG_DIR', process.env.TUI_CONFIG_DIR)
  for (const key of ENV_KEYS) {
    if (!savedEnv.has(key)) savedEnv.set(key, process.env[key])
    delete process.env[key]
  }
  process.env.TUI_CONFIG_DIR = dir
}

afterEach(() => {
  for (const feed of feeds) feed.cancel()
  feeds.length = 0
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  savedEnv.clear()
})

function open(dir: string) {
  isolateEnv(dir)
  const feed = kernelFeed()
  feeds.push(feed)
  if (!feed.applyLlm) throw new Error('kernelFeed has no applyLlm')
  return feed
}

describe('applyLlm persist matches the endpoint, not the active row', () => {
  it('updates the matching row and leaves the active row alone when provider is omitted', () => {
    const dir = writeCatalogue('claude-openai', [
      {
        id: 'claude-openai',
        baseUrl: CCS,
        wireFormat: 'openai_chat',
        model: 'gpt-4o-mini',
        apiKey: 'key-openai',
      },
      {
        id: 'claude',
        baseUrl: 'https://api.anthropic.com',
        wireFormat: 'anthropic_messages',
        model: 'claude-sonnet',
        apiKey: 'key-anthropic',
      },
    ])
    const feed = open(dir)
    const result = feed.applyLlm?.({
      model: 'claude-sonnet-4',
      baseUrl: 'https://api.anthropic.com',
      wireFormat: 'anthropic_messages',
      persist: true,
    })
    expect(result).toEqual({ ok: true })
    const llm = readLlm(dir)
    const openai = llm.providers?.find((p) => p.id === 'claude-openai')
    const anthropic = llm.providers?.find((p) => p.id === 'claude')
    expect(llm.active).toBe('claude')
    expect(openai).toMatchObject({
      baseUrl: CCS,
      wireFormat: 'openai_chat',
      model: 'gpt-4o-mini',
      apiKey: 'key-openai',
    })
    expect(anthropic).toMatchObject({
      model: 'claude-sonnet-4',
      wireFormat: 'anthropic_messages',
      apiKey: 'key-anthropic',
    })
    expect(llm.apiKey).toBe('key-anthropic')
    expect(llm.wireFormat).toBe('anthropic_messages')
    expect(llm.baseUrl).toBe('https://api.anthropic.com')
  })

  it('creates one stable row for an unknown endpoint and does not add a third on repeat', () => {
    const dir = writeCatalogue('local', [
      {
        id: 'local',
        baseUrl: 'http://127.0.0.1:8000/v1',
        wireFormat: 'openai_chat',
        model: 'm1',
        apiKey: 'key-local',
      },
    ])
    const feed = open(dir)
    const patch = {
      model: 'gpt-4o',
      baseUrl: CCS,
      wireFormat: 'openai_responses',
      persist: true,
    }
    expect(feed.applyLlm?.(patch)).toEqual({ ok: true })
    const first = readLlm(dir)
    expect(first.providers).toHaveLength(2)
    expect(first.active).toBe('127.0.0.1:15721--openai_responses')
    expect(first.providers?.find((p) => p.id === 'local')).toMatchObject({
      baseUrl: 'http://127.0.0.1:8000/v1',
      wireFormat: 'openai_chat',
      model: 'm1',
    })
    expect(feed.applyLlm?.(patch)).toEqual({ ok: true })
    expect(readLlm(dir).providers).toHaveLength(2)
  })

  it('does not fail an unknown provider id when the endpoint is present', () => {
    const dir = writeCatalogue('local', [
      { id: 'local', baseUrl: 'http://127.0.0.1:8000/v1', wireFormat: 'openai_chat', model: 'm1' },
    ])
    const feed = open(dir)
    const result = feed.applyLlm?.({
      provider: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      model: 'gpt-4o',
      baseUrl: CCS,
      wireFormat: 'openai_responses',
      persist: true,
    })
    expect(result?.ok).toBe(true)
    expect(result?.reason ?? '').not.toMatch(/unknown provider/)
    expect(readLlm(dir).active).toBe('127.0.0.1:15721--openai_responses')
  })

  it('refuses an unknown provider with no endpoint and leaves the file untouched', () => {
    const dir = writeCatalogue('local', [
      { id: 'local', baseUrl: 'http://127.0.0.1:8000/v1', wireFormat: 'openai_chat', model: 'm1' },
    ])
    const before = readFileSync(join(dir, 'config.json'), 'utf8')
    const feed = open(dir)
    const result = feed.applyLlm?.({ provider: 'nope', persist: true })
    expect(result).toEqual({ ok: false, reason: 'unknown provider: nope' })
    expect(readFileSync(join(dir, 'config.json'), 'utf8')).toBe(before)
  })

  it('rewrites a ccs-claude alias onto the anthropic row and leaves openai_chat alone', () => {
    const dir = writeCatalogue('claude-openai', [
      {
        id: 'claude-openai',
        baseUrl: CCS,
        wireFormat: 'openai_chat',
        model: 'gpt-4o-mini',
        apiKey: 'key-openai',
      },
      {
        id: 'claude',
        baseUrl: CCS,
        wireFormat: 'anthropic_messages',
        model: 'claude-sonnet',
        apiKey: 'key-anthropic',
      },
    ])
    const feed = open(dir)
    const result = feed.applyLlm?.({
      model: ALIAS,
      baseUrl: CCS,
      wireFormat: 'openai_chat',
      persist: true,
    })
    expect(result).toEqual({ ok: true })
    const llm = readLlm(dir)
    expect(llm.providers).toHaveLength(2)
    expect(llm.active).toBe('claude')
    expect(llm.providers?.find((p) => p.id === 'claude-openai')).toMatchObject({
      wireFormat: 'openai_chat',
      model: 'gpt-4o-mini',
      baseUrl: CCS,
    })
    expect(llm.providers?.find((p) => p.id === 'claude')).toMatchObject({
      wireFormat: 'anthropic_messages',
      model: ALIAS,
      apiKey: 'key-anthropic',
    })
    expect(llm.wireFormat).toBe('anthropic_messages')
    expect(JSON.stringify(llm)).not.toContain('192.168.90.62')
  })

  it('a model-only patch updates only the active row', () => {
    const dir = writeCatalogue('claude-openai', [
      {
        id: 'claude-openai',
        baseUrl: CCS,
        wireFormat: 'openai_chat',
        model: 'gpt-4o-mini',
      },
      {
        id: 'claude',
        baseUrl: 'https://api.anthropic.com',
        wireFormat: 'anthropic_messages',
        model: 'claude-sonnet',
      },
    ])
    const feed = open(dir)
    expect(feed.applyLlm?.({ model: 'gpt-4.1', persist: true })).toEqual({ ok: true })
    const llm = readLlm(dir)
    expect(llm.active).toBe('claude-openai')
    expect(llm.providers?.find((p) => p.id === 'claude-openai')?.model).toBe('gpt-4.1')
    expect(llm.providers?.find((p) => p.id === 'claude')?.model).toBe('claude-sonnet')
  })

  it('parks a model-only push on the row that already carries it, not the active row', () => {
    const dir = writeCatalogue('magpie', [
      {
        id: 'magpie',
        baseUrl: 'http://127.0.0.1:3425/v1',
        wireFormat: 'anthropic_messages',
        model: 'group/never-stuck',
        apiKey: 'sk-magpie',
      },
      {
        id: 'claude',
        baseUrl: CCS,
        wireFormat: 'anthropic_messages',
        model: ALIAS,
        apiKey: 'key-anthropic',
      },
    ])
    const feed = open(dir)
    // A host snapshot carries the model but no endpoint. Writing it onto the
    // active row is what put a cc-switch alias on the magpie endpoint.
    expect(feed.applyLlm?.({ model: ALIAS, persist: true })).toEqual({ ok: true })
    const llm = readLlm(dir)
    expect(llm.active).toBe('claude')
    expect(llm.providers?.find((p) => p.id === 'magpie')?.model).toBe('group/never-stuck')
    expect(llm.providers?.find((p) => p.id === 'claude')?.model).toBe(ALIAS)
    expect(llm.model).toBe(ALIAS)
    expect(llm.baseUrl).toBe(CCS)
    expect(llm.apiKey).toBe('key-anthropic')
  })

  it('persists the pushed reasoning dialect so later runs keep it', () => {
    const dir = writeCatalogue('magpie', [
      {
        id: 'magpie',
        baseUrl: 'http://127.0.0.1:3425',
        wireFormat: 'openai_chat',
        model: 'group/stable',
      },
    ])
    const feed = open(dir)
    expect(feed.applyLlm?.({ reasoningDialect: 'openai_chat_deepseek', persist: true })).toEqual({
      ok: true,
    })
    expect(readLlm(dir).reasoningDialect).toBe('openai_chat_deepseek')
    // Unknown values are not written through; they become the inference default.
    expect(feed.applyLlm?.({ reasoningDialect: 'bogus', persist: true })).toEqual({ ok: true })
    expect(readLlm(dir).reasoningDialect).toBe('auto')
  })

  it('omits apiKey without clearing the target, and a switch keeps the target key', () => {
    const dir = writeCatalogue('claude-openai', [
      {
        id: 'claude-openai',
        baseUrl: CCS,
        wireFormat: 'openai_chat',
        model: 'gpt-4o-mini',
        apiKey: 'key-openai',
      },
      {
        id: 'claude',
        baseUrl: 'https://api.anthropic.com',
        wireFormat: 'anthropic_messages',
        model: 'claude-sonnet',
        apiKey: 'key-anthropic',
      },
    ])
    const feed = open(dir)
    expect(
      feed.applyLlm?.({
        model: 'claude-sonnet-4',
        baseUrl: 'https://api.anthropic.com/',
        wireFormat: 'anthropic_messages',
        persist: true,
      }),
    ).toEqual({ ok: true })
    const llm = readLlm(dir)
    const target = llm.providers?.find((p) => p.id === 'claude')
    expect(target?.apiKey).toBe('key-anthropic')
    expect(llm.providers?.find((p) => p.id === 'claude-openai')?.apiKey).toBe('key-openai')
    expect(llm.apiKey).toBe('key-anthropic')
    expect(llm.apiKey).not.toBe('key-openai')
  })
})

describe('startup repair', () => {
  it('deletes an illegal alias row, keeps the anthropic row, and is a no-op the second time', () => {
    const dir = writeCatalogue('claude-openai', [
      {
        id: 'claude-openai',
        baseUrl: CCS,
        wireFormat: 'openai_chat',
        model: ALIAS,
        apiKey: 'key-bad',
      },
      {
        id: 'claude',
        baseUrl: 'https://api.anthropic.com',
        wireFormat: 'anthropic_messages',
        model: ALIAS,
        apiKey: 'key-anthropic',
      },
    ])
    expect(repairPersistedProviders(dir)).toEqual({ changed: true })
    const llm = readLlm(dir)
    expect(llm.providers?.map((p) => p.id)).toEqual(['claude'])
    expect(llm.active).toBe('claude')
    expect(llm.providers?.[0]).toMatchObject({
      wireFormat: 'anthropic_messages',
      apiKey: 'key-anthropic',
      model: ALIAS,
    })
    expect(llm.wireFormat).toBe('anthropic_messages')
    expect(JSON.stringify(llm)).not.toContain('192.168.90.62')
    expect(repairPersistedProviders(dir)).toEqual({ changed: false })
  })

  it('clears a duplicated alias from the active row and points at its owner', () => {
    const dir = writeCatalogue('magpie', [
      {
        id: 'claude',
        baseUrl: CCS,
        wireFormat: 'anthropic_messages',
        model: ALIAS,
        apiKey: 'key-anthropic',
      },
      {
        id: 'magpie',
        baseUrl: 'http://127.0.0.1:3425/v1',
        wireFormat: 'anthropic_messages',
        model: ALIAS,
        apiKey: 'sk-magpie',
      },
    ])
    expect(repairPersistedProviders(dir)).toEqual({ changed: true })
    const llm = readLlm(dir)
    expect(llm.active).toBe('claude')
    expect(llm.providers?.find((p) => p.id === 'claude')?.model).toBe(ALIAS)
    expect(llm.providers?.find((p) => p.id === 'magpie')?.model).toBeUndefined()
    expect(llm.model).toBe(ALIAS)
    expect(llm.baseUrl).toBe(CCS)
    expect(repairPersistedProviders(dir)).toEqual({ changed: false })
  })

  it('keeps the only remaining row even when its wire is illegal', () => {
    const dir = writeCatalogue('claude-openai', [
      {
        id: 'claude-openai',
        baseUrl: CCS,
        wireFormat: 'openai_chat',
        model: ALIAS,
        apiKey: 'key-only',
      },
    ])
    const before = readFileSync(join(dir, 'config.json'), 'utf8')
    expect(repairPersistedProviders(dir)).toEqual({ changed: false })
    expect(readFileSync(join(dir, 'config.json'), 'utf8')).toBe(before)
  })

  it('loadConfig refuses a hand-edited illegal combo without writing the file', () => {
    const dir = writeCatalogue('claude-openai', [
      {
        id: 'claude-openai',
        baseUrl: CCS,
        wireFormat: 'openai_chat',
        model: ALIAS,
        apiKey: 'key-bad',
      },
      {
        id: 'claude',
        baseUrl: 'https://api.anthropic.com',
        wireFormat: 'anthropic_messages',
        model: ALIAS,
        apiKey: 'key-anthropic',
      },
    ])
    const before = readFileSync(join(dir, 'config.json'), 'utf8')
    const cfg = loadConfig({}, dir)
    expect(cfg.llm.wireFormat).toBe('anthropic_messages')
    expect(cfg.llm.baseUrl).toBe('https://api.anthropic.com')
    expect(cfg.llm.apiKey).toBe('key-anthropic')
    expect(readFileSync(join(dir, 'config.json'), 'utf8')).toBe(before)
  })
})
