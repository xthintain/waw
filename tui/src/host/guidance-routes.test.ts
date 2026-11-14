import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { resetGuidanceStore } from '../agent/tool-guidance-store.js'
import type { PolishProvider } from '../agent/tool-guidance-polish.js'
import { buildToolInventory, type ToolEntry } from '../input/toolIndex.js'
import { handleGuidanceRoutes, type GuidanceRouteDeps } from './guidance-routes.js'
import { sendJson } from './http-io.js'

const READ_FILE = {
  name: 'fs::read_file',
  description: '读取工作区内文件全文。',
  usage: '改文件前先读一次。',
  source: 'builtin',
}

/** The inventory the panel audits: one editable tool and one skill-book row. */
function inventoryRows(): ToolEntry[] {
  return [
    ...buildToolInventory({ tools: [READ_FILE], servers: [] }),
    { kind: 'skill', name: 'waw-tools', desc: 'skill book', state: 'loaded' },
  ]
}

function fakeProvider(answer: string | Error): { provider: PolishProvider; calls: number[] } {
  const calls: number[] = []
  return {
    calls,
    provider: {
      async *stream(_messages, signal) {
        calls.push(1)
        if (answer instanceof Error) {
          await new Promise((resolve) => setTimeout(resolve, 5))
          if (signal.aborted) throw new Error('aborted')
          throw answer
        }
        yield { type: 'text', text: answer }
        yield { type: 'finish', end: 'message_stop' }
      },
    },
  }
}

const servers: Array<{ close: () => Promise<void> }> = []
const dirs: string[] = []

async function harness(
  overrides: Partial<GuidanceRouteDeps> & {
    provider?: GuidanceRouteDeps['provider']
  } = {},
): Promise<{ base: string; dir: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'waw-guidance-route-'))
  dirs.push(dir)
  resetGuidanceStore()
  const deps: GuidanceRouteDeps = {
    configDir: dir,
    loopback: true,
    inventory: inventoryRows,
    provider: () => ({ ok: false, reason: '未配置默认模型的 API Key' }),
    ...overrides,
  }
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost')
    void handleGuidanceRoutes(req, res, url, deps)
      .then((handled) => {
        if (!handled) sendJson(res, 404, { ok: false })
      })
      .catch((err) => sendJson(res, 500, { ok: false, message: String(err) }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  servers.push({ close: () => new Promise((resolve) => server.close(() => resolve())) })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return { base: `http://127.0.0.1:${port}`, dir }
}

async function post(base: string, path: string, body: unknown): Promise<Response> {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  resetGuidanceStore()
})

describe('POST /tool-guidance', () => {
  it('saves a note and reports the row /tools will serve', async () => {
    const h = await harness()
    const res = await post(h.base, '/tool-guidance', {
      name: 'fs::read_file',
      usage: ' 只在要改文件时读。 ',
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      ok: true,
      name: 'fs::read_file',
      usage: '只在要改文件时读。',
      overridden: true,
      usageDefault: '改文件前先读一次。',
    })
    const file = JSON.parse(readFileSync(join(h.dir, 'tool-guidance.json'), 'utf8'))
    expect(file.usage['fs::read_file']).toBe('只在要改文件时读。')
    // The same inventory source the panel reads now shows the edit.
    expect(inventoryRows().find((row) => row.name === 'fs::read_file')).toMatchObject({
      usage: '只在要改文件时读。',
      overridden: true,
      usageDefault: '改文件前先读一次。',
    })
  })

  it('clears with an empty note', async () => {
    const h = await harness()
    await post(h.base, '/tool-guidance', { name: 'fs::read_file', usage: '' })
    const res = await post(h.base, '/tool-guidance', { name: 'fs::read_file', usage: '' })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      ok: true,
      usage: '改文件前先读一次。',
      overridden: false,
    })
  })

  it('refuses a non-loopback peer', async () => {
    const h = await harness({ loopback: false })
    expect(
      (await post(h.base, '/tool-guidance', { name: 'fs::read_file', usage: 'x' })).status,
    ).toBe(403)
    expect((await post(h.base, '/tool-guidance/polish', { text: 'x' })).status).toBe(403)
  })

  it('refuses a name that is not a built-in tool row', async () => {
    const h = await harness()
    expect((await post(h.base, '/tool-guidance', { name: 'waw-tools', usage: 'x' })).status).toBe(
      400,
    )
    expect((await post(h.base, '/tool-guidance', { name: 'nope::thing', usage: 'x' })).status).toBe(
      400,
    )
    expect((await post(h.base, '/tool-guidance', { name: 'fs::read_file' })).status).toBe(400)
  })

  it('refuses a note long enough to be a document', async () => {
    const h = await harness()
    const res = await post(h.base, '/tool-guidance', {
      name: 'fs::read_file',
      usage: 'x'.repeat(4001),
    })
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ code: 'too_long' })
  })
})

describe('POST /tool-guidance/polish', () => {
  it('refuses instead of echoing the draft when no key is configured', async () => {
    const h = await harness()
    const res = await post(h.base, '/tool-guidance/polish', {
      name: 'fs::read_file',
      text: '随便写',
    })
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ code: 'no_api_key' })
  })

  it('returns the cleaned paragraph and nothing else', async () => {
    const fake = fakeProvider('```\n用法：改文件前先读一次，确认现状再动手。\n```')
    const h = await harness({ provider: () => ({ ok: true, provider: fake.provider }) })
    const res = await post(h.base, '/tool-guidance/polish', {
      name: 'fs::read_file',
      text: '先读再改',
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      ok: true,
      name: 'fs::read_file',
      text: '改文件前先读一次，确认现状再动手。',
      truncated: false,
    })
    expect(fake.calls).toHaveLength(1)
  })

  it('prefers a refusal over a made-up note when the provider fails', async () => {
    const fake = fakeProvider(new Error('upstream 500'))
    const h = await harness({ provider: () => ({ ok: true, provider: fake.provider }) })
    const res = await post(h.base, '/tool-guidance/polish', {
      name: 'fs::read_file',
      text: '先读再改',
    })
    expect(res.status).toBe(502)
    expect(await res.json()).toMatchObject({ code: 'provider_failed', message: 'upstream 500' })
  })

  it('times out instead of hanging the panel', async () => {
    const provider: PolishProvider = {
      async *stream(_messages, signal) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 500)
          signal.addEventListener('abort', () => {
            clearTimeout(timer)
            reject(new Error('aborted'))
          })
        })
        yield { type: 'text', text: 'never' }
      },
    }
    const h = await harness({
      provider: () => ({ ok: true, provider }),
      timeoutMs: 20,
    })
    const res = await post(h.base, '/tool-guidance/polish', {
      name: 'fs::read_file',
      text: '先读再改',
    })
    expect(res.status).toBe(504)
    expect(await res.json()).toMatchObject({ code: 'timeout' })
  })

  it('needs a draft', async () => {
    const h = await harness({
      provider: () => ({ ok: true, provider: fakeProvider('x').provider }),
    })
    expect((await post(h.base, '/tool-guidance/polish', { text: '   ' })).status).toBe(400)
  })
})
