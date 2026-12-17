import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  captureSseResponse,
  DEFAULT_SSE_DEBUG_DIR,
  redactForDebug,
  sseDebugDir,
  sseDebugEnabled,
  SseDebugStore,
} from '../src/debug/sse-capture'

function sseStream(text: string): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text))
      controller.close()
    },
  })
}

async function waitUntil<T>(fn: () => Promise<T>, ms = 800): Promise<T> {
  const start = Date.now()
  let last: unknown
  while (Date.now() - start < ms) {
    try {
      return await fn()
    } catch (err) {
      last = err
    }
    await new Promise((r) => setTimeout(r, 20))
  }
  if (last instanceof Error) throw last
  return fn()
}

async function readAll(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) chunks.push(value)
  }
  const total = chunks.reduce((n, c) => n + c.byteLength, 0)
  const out = new Uint8Array(total)
  let off = 0
  for (const c of chunks) {
    out.set(c, off)
    off += c.byteLength
  }
  return new TextDecoder().decode(out)
}

describe('sseDebugEnabled', () => {
  it('默认关闭，只有显式开启环境变量才启用', () => {
    expect(sseDebugEnabled({})).toBe(false)
    expect(sseDebugEnabled({ VITEST: 'true' })).toBe(false)
    expect(sseDebugEnabled({ NODE_ENV: 'test' })).toBe(false)
    expect(sseDebugEnabled({ NODE_ENV: 'production' })).toBe(false)
    expect(sseDebugEnabled({ LLM_SSE_DEBUG: '0' })).toBe(false)
    expect(sseDebugEnabled({ LLM_SSE_DEBUG: '1' })).toBe(true)
    expect(sseDebugEnabled({ WAW_SSE_CAPTURE: '1' })).toBe(true)
    expect(sseDebugEnabled({ VITEST: 'true', LLM_SSE_DEBUG: 'on' })).toBe(true)
  })

  it('captureSseResponse 默认原样返回上游流', () => {
    const body = sseStream('data: x\n\n')
    expect(captureSseResponse(body, { url: 'http://x/v1', wireFormat: 'openai_chat' })).toBe(body)
  })
})

describe('sseDebugDir', () => {
  it('默认落在用户私有目录，而不是共享临时目录', () => {
    expect(sseDebugDir({})).toBe(join(homedir(), '.waw', 'sse-debug'))
    expect(DEFAULT_SSE_DEBUG_DIR).toBe(join(homedir(), '.waw', 'sse-debug'))
  })

  it('LLM_SSE_DEBUG_DIR 覆盖默认目录', () => {
    expect(sseDebugDir({ LLM_SSE_DEBUG_DIR: '/var/log/waw-sse' })).toBe('/var/log/waw-sse')
  })
})

describe('redactForDebug', () => {
  it('脱敏 apiKey / authorization，保留其余字段', () => {
    expect(
      redactForDebug({
        model: 'm',
        apiKey: 'sk-secret',
        headers: { authorization: 'Bearer x', accept: 'text/event-stream' },
      }),
    ).toEqual({
      model: 'm',
      apiKey: '[redacted]',
      headers: { authorization: '[redacted]', accept: 'text/event-stream' },
    })
  })
})

describe('SseDebugStore', () => {
  let dir = ''

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true })
  })

  it('完整留下 SSE 与脱敏后的请求体', async () => {
    dir = await mkdtemp(join(tmpdir(), 'waw-sse-'))
    const store = new SseDebugStore(dir, 30 * 60 * 1000)
    const raw = 'data: {"choices":[{"delta":{"reasoning":"plan"}}]}\n\ndata: [DONE]\n\n'
    const tapped = store.capture(
      sseStream(raw),
      { url: 'http://127.0.0.1:8000/v1/chat/completions', wireFormat: 'openai_chat', model: 'm' },
      { model: 'm', apiKey: 'secret' },
    )
    expect(await readAll(tapped)).toBe(raw)
    const list = await waitUntil(async () => {
      const rows = await store.list()
      if (!rows[0] || rows[0].bytes !== Buffer.byteLength(raw)) throw new Error('not flushed')
      return rows
    })
    expect(list).toHaveLength(1)
    expect(list[0]?.bytes).toBe(Buffer.byteLength(raw))
    const sse = await readFile(join(list[0]!.dir, 'response.sse'), 'utf8')
    expect(sse).toBe(raw)
    const req = JSON.parse(await readFile(join(list[0]!.dir, 'request.json'), 'utf8')) as {
      apiKey: string
    }
    expect(req.apiKey).toBe('[redacted]')
    if (process.platform !== 'win32') {
      const dirStat = await stat(list[0]!.dir)
      const fileStat = await stat(join(list[0]!.dir, 'response.sse'))
      const metaStat = await stat(join(list[0]!.dir, 'meta.json'))
      expect(dirStat.mode & 0o777).toBe(0o700)
      expect(fileStat.mode & 0o777).toBe(0o600)
      expect(metaStat.mode & 0o777).toBe(0o600)
    }
  })

  it('上游读到一半出错也会收尾并写 endedAt', async () => {
    dir = await mkdtemp(join(tmpdir(), 'waw-sse-'))
    const store = new SseDebugStore(dir, 30 * 60 * 1000)
    const broken = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"a":1}\n\n'))
        controller.error(new Error('upstream reset'))
      },
    })
    const tapped = store.capture(broken, { url: 'http://x/v1', wireFormat: 'openai_chat' })
    await expect(readAll(tapped)).rejects.toThrow('upstream reset')
    // The tap must still finalise: without finish() the meta keeps `bytes: 0`
    // and no `endedAt`, and the fd stays open.
    const rows = await waitUntil(async () => {
      const list = await store.list()
      if (!list[0]?.endedAt) throw new Error('not finalised')
      return list
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.endedAt).toBeTruthy()
  })

  it('没有 meta.json 的残留目录也会被 prune', async () => {
    dir = await mkdtemp(join(tmpdir(), 'waw-sse-'))
    const orphan = join(dir, 'orphan-without-meta')
    await mkdir(orphan, { recursive: true })
    const store = new SseDebugStore(dir, 30 * 60 * 1000)
    // Aged by the directory itself: a capture that crashed during boot would
    // otherwise live forever (list() cannot see it, so nothing else prunes it).
    const removed = await store.prune(Date.now() + 31 * 60 * 1000)
    expect(removed).toBe(1)
    await expect(readFile(join(orphan, 'meta.json'), 'utf8')).rejects.toThrow()
  })

  it('超过 TTL 的捕获被 prune 掉', async () => {
    dir = await mkdtemp(join(tmpdir(), 'waw-sse-'))
    let now = 1_000_000
    const store = new SseDebugStore(dir, 30 * 60 * 1000, () => now)
    const old = store.capture(sseStream('old'), {
      url: 'http://x/v1',
      wireFormat: 'openai_chat',
    })
    await readAll(old)
    await waitUntil(async () => {
      const rows = await store.list(now)
      if (rows.length !== 1) throw new Error('old capture missing')
      return rows
    })
    now += 31 * 60 * 1000
    const fresh = store.capture(sseStream('new'), {
      url: 'http://x/v1',
      wireFormat: 'openai_chat',
    })
    await readAll(fresh)
    const list = await waitUntil(async () => {
      const rows = await store.list(now)
      if (rows.length !== 1) throw new Error(`want 1 got ${rows.length}`)
      return rows
    })
    expect(list).toHaveLength(1)
    // The file's bytes reach disk asynchronously after the stream ends (the
    // writer flushes independently of the meta write), so poll for content
    // instead of reading once — a bare read intermittently saw the truncated
    // file just before the buffered chunk landed.
    await waitUntil(async () => {
      const sse = await readFile(join(list[0]!.dir, 'response.sse'), 'utf8')
      if (sse !== 'new') throw new Error(`want 'new' got ${JSON.stringify(sse)}`)
      return sse
    })
  })
})
