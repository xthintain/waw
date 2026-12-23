import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { kernelFeed } from '../src/feed/feed.js'
import { WawTools, resolveWawToolsBinary } from '../src/host/native-tools/waw-tools.js'
import type { AgentEvent } from '../src/feed/events.js'
import type { AppConfig } from '../src/config/index.js'

const roots: string[] = []
const binary = resolveWawToolsBinary()
let nativeTools: WawTools | undefined

beforeAll(() => {
  nativeTools = new WawTools(binary)
})

afterAll(async () => {
  await nativeTools?.close()
  for (const dir of roots) rmSync(dir, { recursive: true, force: true })
})

function configDir(): string {
  const dir = join(
    tmpdir(),
    `tui-feed-context-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  )
  mkdirSync(join(dir, 'sessions'), { recursive: true })
  roots.push(dir)
  return dir
}

type Handler = (body: string, res: ServerResponse) => void

async function startServer(
  handler: Handler,
): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => handler(body, res))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no port')
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

function sseAnswer(res: ServerResponse, answer: string): void {
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.write(
    `data: ${JSON.stringify({ choices: [{ delta: { content: answer }, finish_reason: null }] })}\n\n`,
  )
  res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`)
  res.write('data: [DONE]\n\n')
  res.end()
}

const SESSION_ID = 'session-under-test'

/**
 * A window with room for the request's fixed overhead.
 *
 * Every request carries the system prompt (skills index included) and the
 * advertised tool schemas — tens of thousands of tokens before the first
 * history message. A window that the overhead alone nearly fills puts every run
 * over the 90% hard limit, and the hard pass invalidates the background summary
 * the run had just started, so the summary could never complete.
 *
 * Sized here at 55% of the window: above the 50% soft threshold, well below the
 * hard limit (the seeded history is ~48k tokens of the 120k window).
 */
function makeCfg(dir: string, baseUrl: string): AppConfig {
  return {
    workspaceRoot: process.cwd(),
    configDir: dir,
    llm: {
      apiKey: 'test-key',
      baseUrl,
      model: 'test-model',
      wireFormat: 'openai_chat',
      temperature: 0.7,
      reasoningEffort: 'off',
      contextTokens: 120_000,
      autoCompact: true,
      compactThreshold: 0.5,
    },
    shellPolicy: { whitelist: [], blacklist: [] },
    toolBlacklist: [],
  }
}

/** History above a 50% threshold, below the 90% hard limit. */
function seedSession(dir: string): void {
  const meta = {
    id: SESSION_ID,
    title: 'seeded',
    createdAt: 1,
    updatedAt: 1,
    workspaceRoot: process.cwd(),
  }
  const messages = [
    { role: 'user', content: 'first '.repeat(40) },
    { role: 'assistant', content: 'ok' },
    // ~40k + ~8k tokens at the estimator's 4 ASCII chars per token.
    { role: 'tool', tool_call_id: 't1', content: 'x'.repeat(160_000) },
    { role: 'tool', tool_call_id: 't2', content: 'y'.repeat(32_000) },
    { role: 'user', content: 'follow up' },
    { role: 'assistant', content: 'ok' },
  ]
  const lines = [JSON.stringify({ meta }), ...messages.map((m) => JSON.stringify({ m }))]
  writeFileSync(join(dir, 'sessions', `${SESSION_ID}.jsonl`), lines.join('\n'))
}

async function waitFor(check: () => boolean, timeoutMs = 20_000): Promise<void> {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for condition')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

/**
 * The kernel persists a turn through a fire-and-forget sink, so `done` can
 * arrive before the JSONL is on disk. Poll the file instead of assuming order.
 */
async function waitForSessionFile(
  dir: string,
  predicate: (text: string) => boolean,
  timeoutMs = 20_000,
): Promise<string> {
  const path = join(dir, 'sessions', `${SESSION_ID}.jsonl`)
  const started = Date.now()
  for (;;) {
    try {
      const text = readFileSync(path, 'utf8')
      if (predicate(text)) return text
    } catch {
      // not written yet
    }
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for session file')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

async function readyFeed(cfg: AppConfig): Promise<{
  feed: ReturnType<typeof kernelFeed>
  events: AgentEvent[]
}> {
  const feed = kernelFeed(cfg, { nativeTools })
  const events: AgentEvent[] = []
  feed.subscribe((e) => events.push(e))
  const loaded = await feed.session(SESSION_ID)
  expect(loaded).not.toBeNull()
  events.length = 0
  return { feed, events }
}

describe('feed explicit blocking compaction & unified context timeline', () => {
  it('blocks the current run to summarize over threshold on a monotonic timeline', async () => {
    const dir = configDir()
    seedSession(dir)
    let summaryCalls = 0
    const server = await startServer((body, res) => {
      if (body.includes('上下文压缩器')) {
        summaryCalls += 1
        sseAnswer(res, 'COMPRESSED-OLDER')
        return
      }
      sseAnswer(res, 'done')
    })
    let feed: ReturnType<typeof kernelFeed> | undefined
    try {
      const ready = await readyFeed(makeCfg(dir, server.baseUrl))
      feed = ready.feed
      const { events } = ready

      feed.run('next')
      await waitFor(() => events.some((e) => e.type === 'state' && e.state === 'done'))
      expect(summaryCalls).toBe(1)

      const statsFrames = events.filter(
        (e): e is Extract<AgentEvent, { type: 'context_stats' }> => e.type === 'context_stats',
      )
      // Strict monotonic sequence numbers across the entire timeline.
      for (let i = 1; i < statsFrames.length; i += 1) {
        expect((statsFrames[i]!.seq ?? 0) > (statsFrames[i - 1]!.seq ?? 0)).toBe(true)
      }

      const startIdx = statsFrames.findIndex(
        (e) => e.reason === 'threshold' && e.compressing === true && e.blocking === true,
      )
      const doneIdx = statsFrames.findIndex(
        (e) => e.reason === 'summary-ready' && e.phase === 'done' && e.blocking === false,
      )
      expect(startIdx).toBeGreaterThanOrEqual(0)
      expect(doneIdx).toBeGreaterThan(startIdx)

      const before = statsFrames.find((e) => e.reason === 'run-start')
      const seededTokens = before?.historyTokens ?? 0
      const done = statsFrames[doneIdx]!
      expect(seededTokens).toBeGreaterThan(0)
      expect(done.compressed).toBe(true)
      expect(done.historyTokens ?? 0).toBeLessThan(seededTokens / 2)
      expect(done.usedTokens).toBeGreaterThan(done.historyTokens ?? 0)
      expect(done.beforeTokens).toBe(before?.usedTokens)
      expect(done.savedTokens ?? 0).toBeGreaterThan(0)

      const file = await waitForSessionFile(dir, (text) => text.includes('[上下文压缩]'))
      const saved = file
        .split('\n')
        .slice(1)
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { m?: { role: string; content: string } })
        .map((row) => row.m)
        .filter((m): m is { role: string; content: string } => Boolean(m))
      expect(saved[0]?.content.startsWith('[上下文压缩]')).toBe(true)
      expect(saved.some((m) => m.content === 'follow up')).toBe(true)
    } finally {
      await feed?.dispose?.()
      await server.close()
    }
  })

  it('does not start a summary the run that starts over the hard limit would fold away', async () => {
    const dir = configDir()
    seedSession(dir)
    let summaryCalls = 0
    const server = await startServer((body, res) => {
      if (body.includes('上下文压缩器')) {
        summaryCalls += 1
        sseAnswer(res, 'COMPRESSED-OLDER')
        return
      }
      sseAnswer(res, 'done')
    })
    let feed: ReturnType<typeof kernelFeed> | undefined
    try {
      const cfg = makeCfg(dir, server.baseUrl)
      // A window the fixed overhead alone overflows its 90% line: every run
      // starts over the hard limit, so the synchronous fold is the only fold
      // that turn can use, and a summary started for it is dead on arrival.
      cfg.llm.contextTokens = 12_000
      const ready = await readyFeed(cfg)
      feed = ready.feed
      const { events } = ready

      feed.run('next')
      await waitFor(() => events.some((e) => e.type === 'state' && e.state === 'done'))

      // The run really was in that regime (otherwise this test proves nothing).
      expect(
        events.some(
          (e) => e.type === 'context_stats' && e.reason === 'hard-limit' && e.blocking === true,
        ),
      ).toBe(true)
      // …and the summary it could never use was never requested, nor announced.
      expect(summaryCalls).toBe(0)
      expect(events.some((e) => e.type === 'context_stats' && e.reason === 'threshold')).toBe(false)
      await waitForSessionFile(dir, () => true)
    } finally {
      await feed?.dispose?.()
      await server.close()
    }
  })

  it('asks the summarizer about the tool calls, with both ends of their output', async () => {
    const dir = configDir()
    // A session whose substance is in tool calls: a branch name in the
    // arguments and an error at the END of a long result. The old prompt only
    // carried tool names and the first 200 characters, so neither could survive
    // a compaction no matter what the summarizer did.
    const meta = {
      id: SESSION_ID,
      title: 'tool-heavy',
      createdAt: 1,
      updatedAt: 1,
      workspaceRoot: process.cwd(),
    }
    const messages = [
      { role: 'user', content: '起始约束：必须用 pnpm，不要改 public API。' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'call-1',
            function: {
              name: 'shell::exec',
              arguments: '{"command":"git checkout -b feature/ctx-quality"}',
            },
          },
          {
            id: 'call-2',
            function: { name: 'fs::read', arguments: '{"path":"src/compaction-quality.ts"}' },
          },
        ],
      },
      {
        role: 'tool',
        tool_call_id: 'call-1',
        content: 'x'.repeat(140_000) + '\nRESULT-TAIL: 端口 8787 已被占用',
      },
      { role: 'tool', tool_call_id: 'call-2', content: 'y'.repeat(40_000) },
      { role: 'user', content: '继续' },
      { role: 'assistant', content: 'ok' },
    ]
    writeFileSync(
      join(dir, 'sessions', `${SESSION_ID}.jsonl`),
      [JSON.stringify({ meta }), ...messages.map((m) => JSON.stringify({ m }))].join('\n'),
    )

    let summaryBody = ''
    const server = await startServer((body, res) => {
      if (body.includes('上下文压缩器')) {
        summaryBody = body
        sseAnswer(res, 'COMPRESSED-OLDER')
        return
      }
      sseAnswer(res, 'done')
    })
    let feed: ReturnType<typeof kernelFeed> | undefined
    try {
      const ready = await readyFeed(makeCfg(dir, server.baseUrl))
      feed = ready.feed
      const { events } = ready
      feed.run('next')
      await waitFor(() => events.some((e) => e.type === 'state' && e.state === 'done'))
      await waitFor(() => summaryBody !== '')
      expect(summaryBody).toContain('feature/ctx-quality')
      expect(summaryBody).toContain('src/compaction-quality.ts')
      expect(summaryBody).toContain('RESULT-TAIL: 端口 8787 已被占用')
    } finally {
      await feed?.dispose?.()
      await server.close()
    }
  })

  it('falls back to extractive compression inline when the summary request fails', async () => {
    const dir = configDir()
    seedSession(dir)
    const server = await startServer((body, res) => {
      if (body.includes('上下文压缩器')) {
        res.writeHead(500, { 'content-type': 'text/plain' })
        res.end('nope')
        return
      }
      sseAnswer(res, 'done')
    })
    let feed: ReturnType<typeof kernelFeed> | undefined
    try {
      const ready = await readyFeed(makeCfg(dir, server.baseUrl))
      feed = ready.feed
      const { events } = ready

      feed.run('next')
      await waitFor(() => events.some((e) => e.type === 'state' && e.state === 'done'))
      expect(
        events.some(
          (e) =>
            e.type === 'context_stats' &&
            e.reason === 'fallback' &&
            e.phase === 'done' &&
            e.compressing === false &&
            e.blocking === false,
        ),
      ).toBe(true)

      const file = await waitForSessionFile(dir, (text) => text.includes('[上下文压缩]'))
      expect(file).toContain('[上下文压缩]')
    } finally {
      await feed?.dispose?.()
      await server.close()
    }
  })

  it('explicitly blocks the current run until model summary finishes', async () => {
    const dir = configDir()
    seedSession(dir)
    let summaryCalls = 0
    let mainCalls = 0
    let releaseSummary: (() => void) | null = null
    const summaryGate = new Promise<void>((resolve) => {
      releaseSummary = resolve
    })
    const server = await startServer((body, res) => {
      if (body.includes('上下文压缩器')) {
        summaryCalls += 1
        void summaryGate.then(() => sseAnswer(res, 'COMPRESSED-OLDER'))
        return
      }
      mainCalls += 1
      sseAnswer(res, 'done')
    })
    let feed: ReturnType<typeof kernelFeed> | undefined
    try {
      const ready = await readyFeed(makeCfg(dir, server.baseUrl))
      feed = ready.feed
      const { events } = ready
      feed.run('next')
      // The current run blocks explicitly on compaction before making any main LLM call.
      await waitFor(() =>
        events.some(
          (e) =>
            e.type === 'context_stats' &&
            e.blocking === true &&
            e.phase === 'compacting' &&
            e.reason === 'threshold',
        ),
      )
      await waitFor(() => summaryCalls === 1)
      expect(mainCalls).toBe(0)

      releaseSummary?.()
      await waitFor(() => events.some((e) => e.type === 'state' && e.state === 'done'))
      expect(mainCalls).toBe(1)
      expect(
        events.some(
          (e) =>
            e.type === 'context_stats' &&
            e.reason === 'summary-ready' &&
            e.phase === 'done' &&
            e.blocking === false,
        ),
      ).toBe(true)
    } finally {
      releaseSummary?.()
      await feed?.dispose?.()
      await server.close()
    }
  })

  it('runs manual /compact with explicit blocking frames and full calibrated overhead', async () => {
    const dir = configDir()
    seedSession(dir)
    const server = await startServer((body, res) => {
      if (body.includes('上下文压缩器')) {
        sseAnswer(res, 'MANUAL-SUMMARY')
        return
      }
      sseAnswer(res, 'done')
    })
    let feed: ReturnType<typeof kernelFeed> | undefined
    try {
      const ready = await readyFeed(makeCfg(dir, server.baseUrl))
      feed = ready.feed
      const { events } = ready
      const outcome = await feed.compactOutcome()
      expect(outcome.ok).toBe(true)
      const frames = events.filter(
        (e): e is Extract<AgentEvent, { type: 'context_stats' }> => e.type === 'context_stats',
      )
      const start = frames.find((f) => f.reason === 'manual' && f.blocking === true)
      const done = frames.find((f) => f.reason === 'manual' && f.phase === 'done')
      expect(start).toBeDefined()
      expect(done).toBeDefined()
      expect((done!.seq ?? 0) > (start!.seq ?? 0)).toBe(true)
      // Must include prompt + tool overhead, never dropping to bare historyTokens.
      expect(done!.usedTokens).toBeGreaterThan(done!.historyTokens ?? 0)
      expect(done!.savedTokens ?? 0).toBeGreaterThan(0)
    } finally {
      await feed?.dispose?.()
      await server.close()
    }
  })

  it('reports a manual compaction as busy while a run is active', async () => {
    const dir = configDir()
    seedSession(dir)
    const server = await startServer((body, res) =>
      sseAnswer(res, body.includes('上下文压缩器') ? 'summary' : 'done'),
    )
    let feed: ReturnType<typeof kernelFeed> | undefined
    try {
      const ready = await readyFeed(makeCfg(dir, server.baseUrl))
      feed = ready.feed
      const { events } = ready
      feed.run('next')
      const outcome = await feed.compactOutcome()
      expect(outcome).toMatchObject({ ok: false, reason: 'busy' })
      // Let the run finish before afterAll deletes the session directory: the
      // kernel writes the JSONL asynchronously and would otherwise race the rm.
      await waitFor(() => events.some((e) => e.type === 'state' && e.state === 'done'))
      await waitForSessionFile(dir, () => true)
    } finally {
      await feed?.dispose?.()
      await server.close()
    }
  })
})

/**
 * The chip has one number, and it is the size of the request.
 *
 * A gateway that caches the prompt server-side can report only the uncached
 * delta as `usage.input_tokens` (a 224k request answered "2.4k"). Relaying
 * that collapsed the meter to a few thousand and back every LLM round. The
 * frame must stay on the local estimate, and the delivered frames must all
 * describe the same request size.
 */
describe('provider usage that is not the prompt size', () => {
  it('keeps every frame on the estimate when the endpoint reports a delta', async () => {
    const dir = configDir()
    seedSession(dir)
    const server = await startServer((_body, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(
        `data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: null }] })}\n\n`,
      )
      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 5, completion_tokens: 2 },
        })}\n\n`,
      )
      res.write('data: [DONE]\n\n')
      res.end()
    })
    let feed: ReturnType<typeof kernelFeed> | undefined
    try {
      const cfg = makeCfg(dir, server.baseUrl)
      cfg.llm.contextTokens = 500_000
      cfg.llm.autoCompact = false
      const ready = await readyFeed(cfg)
      feed = ready.feed
      const { events } = ready

      feed.run('next')
      await waitFor(() => events.some((e) => e.type === 'state' && e.state === 'done'))

      const stats = events.filter(
        (e): e is Extract<AgentEvent, { type: 'context_stats' }> => e.type === 'context_stats',
      )
      expect(stats.length).toBeGreaterThan(0)
      // The seeded history alone is ~48k tokens; none of the frames may claim
      // the request was a five-token one.
      for (const frame of stats) expect(frame.usedTokens).toBeGreaterThan(10_000)
      expect(stats.some((frame) => frame.measured)).toBe(false)
    } finally {
      await feed?.dispose?.()
      await server.close()
    }
  })
})
