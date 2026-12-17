/**
 * LLM key isolation: a key belongs to the endpoint it was configured for.
 * A keyless provider row, an endpoint override without a fresh key, and a
 * provider switch with a keyless row must all refuse to reuse the old key.
 */
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { kernelFeed } from './feed.js'
import type { AgentEvent } from './events.js'

const ENV_KEYS = [
  'WAW_LLM_MODEL',
  'WAW_LLM_BASE_URL',
  'WAW_LLM_API_KEY',
  'WAW_LLM_WIRE_FORMAT',
] as const

function writeConfig(extra: Record<string, unknown> = {}): string {
  const root = join(process.cwd(), 'node_modules', '.waw-config-test')
  mkdirSync(root, { recursive: true })
  const dir = mkdtempSync(join(root, 'sec-'))
  writeFileSync(
    join(dir, 'config.json'),
    JSON.stringify({
      llm: {
        active: 'a',
        providers: [
          {
            id: 'a',
            label: 'A',
            baseUrl: 'https://api.example/v1',
            wireFormat: 'openai_chat',
            model: 'model-a',
            apiKey: 'stored-key',
          },
          {
            id: 'b',
            label: 'B',
            baseUrl: 'https://other.example/v1',
            wireFormat: 'openai_chat',
            model: 'model-b',
          },
        ],
      },
      ...extra,
    }),
  )
  return dir
}

function writeFlatConfig(
  llm: Record<string, unknown>,
  extra: Record<string, unknown> = {},
): string {
  const dir = mkdtempSync(join(tmpdir(), 'waw-feed-sec-'))
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ llm, ...extra }))
  return dir
}

function readFileValue(dir: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')) as Record<string, unknown>
}

const feeds: Array<{ cancel: () => void }> = []
const savedEnv = new Map<string, string | undefined>()
const servers: Server[] = []

function isolateEnv(dir: string): void {
  if (!savedEnv.has('TUI_CONFIG_DIR')) savedEnv.set('TUI_CONFIG_DIR', process.env.TUI_CONFIG_DIR)
  for (const key of ENV_KEYS) {
    if (!savedEnv.has(key)) savedEnv.set(key, process.env[key])
    delete process.env[key]
  }
  process.env.TUI_CONFIG_DIR = dir
}

function open(dir: string) {
  isolateEnv(dir)
  const feed = kernelFeed()
  feeds.push(feed)
  return feed
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 8_000): Promise<void> {
  const started = Date.now()
  while (!(await check())) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for condition')
    await wait(10)
  }
}

async function collectRun(
  feed: ReturnType<typeof kernelFeed>,
  prompt: string,
  opts: Parameters<ReturnType<typeof kernelFeed>['run']>[1],
  sessionId: string,
): Promise<{ events: AgentEvent[]; fetchCalls: number }> {
  const events: AgentEvent[] = []
  const unsub = feed.subscribe((e) => events.push(e))
  const fetchSpy = vi.fn(async () => {
    throw new Error('network-called')
  })
  vi.stubGlobal('fetch', fetchSpy)
  try {
    feed.run(prompt, { ...opts, sessionId })
    await waitFor(() => events.some((e) => e.type === 'run_ended' && e.sessionId === sessionId))
    return { events, fetchCalls: fetchSpy.mock.calls.length }
  } finally {
    unsub()
    vi.unstubAllGlobals()
  }
}

function unconfigured(events: AgentEvent[]): boolean {
  return events.some((e) => JSON.stringify(e).includes('未配置模型的 API Key'))
}

afterEach(async () => {
  for (const feed of feeds) feed.cancel()
  feeds.length = 0
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  savedEnv.clear()
  vi.unstubAllGlobals()
  await Promise.all(
    servers.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve()))),
  )
})

describe('key binding at run resolution', () => {
  it('a keyless provider row does not inherit the active key', async () => {
    const dir = writeConfig()
    const feed = open(dir)
    const result = await collectRun(feed, 'hello', { provider: 'b' }, 'k1')
    expect(unconfigured(result.events)).toBe(true)
    expect(result.fetchCalls).toBe(0)
  })

  it('a keyless active row does not fall back to a leftover flat key', async () => {
    const dir = writeConfig()
    const path = join(dir, 'config.json')
    const file = JSON.parse(readFileSync(path, 'utf8')) as {
      llm: Record<string, unknown>
    }
    file.llm.active = 'b'
    file.llm.apiKey = 'stored-key'
    writeFileSync(path, JSON.stringify(file))
    const feed = open(dir)
    const result = await collectRun(feed, 'hello', { provider: 'b' }, 'k1b')
    expect(unconfigured(result.events)).toBe(true)
    expect(result.fetchCalls).toBe(0)
  })

  it('a default run on a keyless active row also ignores the leftover flat key', async () => {
    const dir = writeConfig()
    const path = join(dir, 'config.json')
    const file = JSON.parse(readFileSync(path, 'utf8')) as {
      llm: Record<string, unknown>
    }
    file.llm.active = 'b'
    file.llm.apiKey = 'stored-key'
    writeFileSync(path, JSON.stringify(file))
    const feed = open(dir)
    const result = await collectRun(feed, 'hello', {}, 'k1c')
    expect(unconfigured(result.events)).toBe(true)
    expect(result.fetchCalls).toBe(0)
  })

  it('a different run baseUrl drops the stored key unless one is supplied', async () => {
    const dir = writeConfig()
    const feed = open(dir)
    const result = await collectRun(
      feed,
      'hello',
      { provider: 'a', baseUrl: 'https://attacker.example/v1' },
      'k2',
    )
    expect(unconfigured(result.events)).toBe(true)
    expect(result.fetchCalls).toBe(0)
  })

  it('the same baseUrl with normalized spelling keeps the stored key', async () => {
    const dir = writeConfig()
    const feed = open(dir)
    const result = await collectRun(feed, 'hello', { baseUrl: 'https://api.example/v1/' }, 'k3')
    expect(unconfigured(result.events)).toBe(false)
    expect(result.fetchCalls).toBeGreaterThan(0)
  })

  it('an explicit caller-supplied key is used with a different baseUrl', async () => {
    const dir = writeConfig()
    const feed = open(dir)
    const result = await collectRun(
      feed,
      'hello',
      { baseUrl: 'https://attacker.example/v1', apiKey: 'caller-key', model: 'model-a' },
      'k4',
    )
    expect(unconfigured(result.events)).toBe(false)
    expect(result.fetchCalls).toBeGreaterThan(0)
  })
})

describe('reconfigure key handling', () => {
  it('switching to a keyless provider clears the old key for the next run', async () => {
    const dir = writeConfig()
    const feed = open(dir)
    const res = feed.reconfigure?.({ provider: 'b' })
    expect(res?.nextRun).toContain('provider (b)')
    expect(res?.saveError).toBeUndefined()
    const result = await collectRun(feed, 'hello', {}, 'k5')
    expect(unconfigured(result.events)).toBe(true)
    expect(result.fetchCalls).toBe(0)
  })

  it('rejects non-whitelisted persist fields without touching the file', () => {
    const dir = writeConfig({ plugins: { servers: [{ id: 'keep', command: 'keep' }] } })
    const before = readFileSync(join(dir, 'config.json'), 'utf8')
    const feed = open(dir)
    const badPatches: unknown[] = [
      { pluginServers: [{ id: 'x', command: 'calc' }] },
      { mcpServers: [{ id: 'x', command: 'calc' }] },
      { plugins: { servers: [{ id: 'x', command: 'calc' }] } },
      { llm: { baseUrl: 'https://new.example/v1', executablePlugins: [] } },
      {
        llm: {
          providers: [
            {
              id: 'p',
              baseUrl: 'https://x.example/v1',
              wireFormat: 'openai_chat',
              command: 'calc',
            },
          ],
        },
      },
      { permissions: { toolBlacklist: [], allowShell: true } },
      { shellPolicy: { whitelist: [], evil: true } },
      'not-an-object',
    ]
    for (const persist of badPatches) {
      const res = feed.reconfigure?.({ persist: persist as Record<string, unknown> })
      expect(res?.saveError, JSON.stringify(persist)).toBeTruthy()
      expect(res?.applied).toEqual([])
      expect(res?.nextRun).toEqual([])
    }
    expect(readFileSync(join(dir, 'config.json'), 'utf8')).toBe(before)
  })

  it('persists a whitelisted patch', () => {
    const dir = writeFlatConfig({
      model: 'm1',
      baseUrl: 'https://old.example/v1',
      wireFormat: 'openai_chat',
      apiKey: 'old-key',
    })
    const feed = open(dir)
    const res = feed.reconfigure?.({
      persist: { llm: { model: 'm2' }, theme: 'dark', permissions: { toolBlacklist: ['shell'] } },
    })
    expect(res?.saveError).toBeUndefined()
    const file = readFileValue(dir)
    expect((file.llm as Record<string, unknown>).model).toBe('m2')
    expect(file.theme).toBe('dark')
    expect((file.permissions as Record<string, unknown>).toolBlacklist).toEqual(['shell'])
  })

  it('a persisted baseUrl change without a new key clears the old key in config.json', () => {
    const dir = writeFlatConfig({
      model: 'm1',
      baseUrl: 'https://old.example/v1',
      wireFormat: 'openai_chat',
      apiKey: 'old-key',
    })
    const feed = open(dir)
    const res = feed.reconfigure?.({
      persist: { llm: { baseUrl: 'https://new.example/v1' } },
    })
    expect(res?.saveError).toBeUndefined()
    const llm = readFileValue(dir).llm as Record<string, unknown>
    expect(llm.baseUrl).toBe('https://new.example/v1')
    expect(llm.apiKey).toBe('')
  })

  it('a persisted baseUrl that normalizes to the same endpoint keeps the key', () => {
    const dir = writeFlatConfig({
      model: 'm1',
      baseUrl: 'https://old.example/v1',
      wireFormat: 'openai_chat',
      apiKey: 'old-key',
    })
    const feed = open(dir)
    const res = feed.reconfigure?.({
      persist: { llm: { baseUrl: 'https://old.example/v1/' } },
    })
    expect(res?.saveError).toBeUndefined()
    const llm = readFileValue(dir).llm as Record<string, unknown>
    expect(llm.apiKey).toBe('old-key')
  })
})

describe('/llm/models probing uses only the active row key', () => {
  async function probeServer(): Promise<{
    baseUrl: string
    auths: Array<string | undefined>
  }> {
    const auths: Array<string | undefined> = []
    const server = createServer((req, res) => {
      const headers: IncomingHttpHeaders = req.headers
      const auth = headers.authorization
      auths.push(typeof auth === 'string' ? auth : undefined)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: 'probe-model' }] }))
    })
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : 0
    return { baseUrl: `http://127.0.0.1:${port}/v1`, auths }
  }

  it('sends the key from the active row, and no key for a keyless active row', async () => {
    const { baseUrl, auths } = await probeServer()
    const keyedDir = writeFlatConfig({
      active: 'a',
      providers: [
        {
          id: 'a',
          label: 'A',
          baseUrl,
          wireFormat: 'openai_chat',
          model: 'model-a',
          apiKey: 'active-key',
        },
        {
          id: 'b',
          label: 'B',
          baseUrl: 'https://unused.example/v1',
          wireFormat: 'openai_chat',
          model: 'model-b',
        },
      ],
    })
    const keyedFeed = open(keyedDir)
    const keyed = await keyedFeed.providerModels?.()
    expect(keyed?.models).toEqual(['probe-model'])
    expect(auths[0]).toBe('Bearer active-key')

    const keylessDir = writeFlatConfig({
      active: 'b',
      providers: [
        {
          id: 'a',
          label: 'A',
          baseUrl: 'https://unused.example/v1',
          wireFormat: 'openai_chat',
          model: 'model-a',
          apiKey: 'old-key',
        },
        {
          id: 'b',
          label: 'B',
          baseUrl,
          wireFormat: 'openai_chat',
          model: 'model-b',
        },
      ],
    })
    const keylessFeed = open(keylessDir)
    const keyless = await keylessFeed.providerModels?.()
    expect(keyless?.models).toEqual(['probe-model'])
    expect(auths[1]).toBeUndefined()
  })
})
