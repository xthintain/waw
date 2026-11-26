/**
 * The TUI now remembers the conversation, and `/compact` acts on it.
 *
 * `feed.run` used to build a fresh empty message list per submit, so the model saw
 * only the newest prompt — everything before it was gone, and there was nothing for
 * `/compact` to compact. The session file had been storing the whole message list all
 * along; it was simply never read back.
 *
 * The memory test drives the REAL kernel (stub model, so it is instant and
 * deterministic) and reads the session file, which is the only honest place to look:
 * the transcript would look identical whether or not the model could see the history.
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { render } from 'ink-testing-library'
import { createElement } from 'react'
import { kernelFeed as createFeed } from '../src/feed/feed.js'
import { createEchoLlm } from '../src/agent/echo-llm.js'

/**
 * Turns in this suite run on the deterministic echo double: a keyless host now
 * FAILS its turn instead of producing a demo reply, and these cases need a turn
 * that really calls a tool without touching the network.
 */
const kernelFeed = (config?: Parameters<typeof createFeed>[0]) =>
  createFeed(config, { llm: createEchoLlm() })
import { compactToTarget } from '../src/agent/context.js'
import { appReducer, initialState } from '../src/ui-state/reducer.js'
import { App } from '../src/app.js'
import type { AgentEvent } from '../src/feed/events.js'
import type { Feed } from '../src/feed/feed.js'
import type { LlmMessage } from '@waw/llm-compat'

/** An isolated config dir with a stub model: no endpoint, instant turns. */
function stubConfigDir(): string {
  const root = join(process.cwd(), 'node_modules', '.waw-memory-test')
  mkdirSync(root, { recursive: true })
  const dir = mkdtempSync(join(root, 'cfg-'))
  writeFileSync(
    join(dir, 'config.json'),
    JSON.stringify({ llm: { model: 'stub', wireFormat: 'openai_chat', contextTokens: 128_000 } }),
  )
  return dir
}

/** Every message the session file holds, newest file first. */
function savedMessages(dir: string, sessionPath: string): LlmMessage[] {
  const text = readFileSync(sessionPath, 'utf8')
  return text
    .split('\n')
    .map((l) => {
      try {
        return JSON.parse(l) as { m?: LlmMessage }
      } catch {
        return {}
      }
    })
    .filter((o): o is { m: LlmMessage } => !!o.m)
    .map((o) => o.m)
}

/** The session file holding a given string — readdir order is not age order. */
const sessionWith = (dir: string, needle: string): string => {
  const files = readdirSync(join(dir, 'sessions')).filter((f) => f.endsWith('.jsonl'))
  const hit = files.find((f) => readFileSync(join(dir, 'sessions', f), 'utf8').includes(needle))
  if (!hit) throw new Error('no session file holds ' + needle)
  return join(dir, 'sessions', hit)
}

/** Submit and wait for the turn to close. */
async function submit(feed: Feed, prompt: string): Promise<void> {
  const done = new Promise<void>((resolve) => {
    const off = feed.subscribe((e: AgentEvent) => {
      if (e.type === 'state' && (e.state === 'done' || e.state === 'err')) {
        off()
        resolve()
      }
    })
  })
  feed.run(prompt)
  await done
  // The session write is fire-and-forget at turn end.
  await new Promise((r) => setTimeout(r, 80))
}

describe('the conversation survives across submissions', () => {
  it('hands the model what was said before', async () => {
    const dir = stubConfigDir()
    process.env.TUI_CONFIG_DIR = dir
    const feed = kernelFeed()
    await submit(feed, 'remember: alpha')
    await submit(feed, 'and now?')
    feed.cancel()

    const msgs = savedMessages(dir, sessionWith(dir, 'and now?'))
    const text = JSON.stringify(msgs)
    expect(text).toContain('remember: alpha')
    expect(text).toContain('and now?')
    // The second turn saw the first turn's content, not only its own prompt.
    const secondPromptAt = msgs.findIndex(
      (m) => m.role === 'user' && String(m.content).includes('and now?'),
    )
    const firstPromptAt = msgs.findIndex(
      (m) => m.role === 'user' && String(m.content).includes('remember: alpha'),
    )
    expect(firstPromptAt).toBeGreaterThanOrEqual(0)
    expect(firstPromptAt).toBeLessThan(secondPromptAt)
  }, 30_000)

  it('forgets it on /new, instead of quietly carrying it on', async () => {
    const dir = stubConfigDir()
    process.env.TUI_CONFIG_DIR = dir
    const feed = kernelFeed()
    await submit(feed, 'remember: alpha')
    feed.newSession?.()
    await submit(feed, 'fresh start')
    feed.cancel()

    const msgs = savedMessages(dir, sessionWith(dir, 'fresh start'))
    const text = JSON.stringify(msgs)
    expect(text).toContain('fresh start')
    expect(text).not.toContain('remember: alpha')
  }, 30_000)
})

describe('compactToTarget', () => {
  const big = (n: number) => `body ${n} `.repeat(300)
  const msgs = (n: number): LlmMessage[] =>
    Array.from({ length: n }, (_, i) => ({
      role: 'tool' as const,
      tool_call_id: `t${i}`,
      content: big(i),
    }))

  it('drops bodies until the context fits, and reports what it did', () => {
    const m = msgs(6)
    const report = compactToTarget(m, 400)
    expect(report).not.toBeNull()
    expect(report!.after).toBeLessThan(report!.before)
    expect(report!.dropped).toBeGreaterThan(0)
    expect(m.filter((x) => x.content === '[compacted]').length).toBeGreaterThan(0)
  })

  it('does nothing when the context already fits', () => {
    expect(compactToTarget(msgs(2), 128_000)).toBeNull()
  })

  it('does nothing when there is nothing left to drop', () => {
    const m = msgs(3)
    compactToTarget(m, 10) // flattens everything it can
    expect(compactToTarget(m, 10)).toBeNull()
  })
})

describe('/compact and /new reach the feed', () => {
  it('/compact sets the intent only; the App performs it', () => {
    const s = appReducer(initialState(), { type: 'runCommand', name: 'compact' })
    expect(s.compactRequested).toBe(true)
    const done = appReducer(s, { type: 'compactHandled' })
    expect(done.compactRequested).toBe(false)
  })

  it('/new resets the transcript AND asks the feed to forget the conversation', () => {
    const s = appReducer(initialState(), { type: 'runCommand', name: 'new' })
    expect(s.newSessionRequested).toBe(true)
    expect(s.blocks).toEqual([])
  })

  it('prints what /compact did', async () => {
    const calls: number[] = []
    const feed: Feed = {
      subscribe: () => () => {},
      run() {},
      queue() {},
      respond() {},
      cancel() {},
      compact() {
        calls.push(1)
        return { dropped: 3, before: 12_000, after: 4_000 }
      },
    }
    const { lastFrame, stdin, unmount } = render(createElement(App, { feed }))
    stdin.write('/compact')
    await new Promise((r) => setTimeout(r, 30))
    stdin.write('\r')
    await new Promise((r) => setTimeout(r, 60))
    const frame = lastFrame() ?? ''
    unmount()
    expect(calls).toHaveLength(1)
    expect(frame).toMatch(/已压缩 3 条工具结果/)
    expect(frame).toMatch(/12k → 4\.0k/)
  })

  it('says so when there was nothing to compact, rather than nothing at all', async () => {
    const feed: Feed = {
      subscribe: () => () => {},
      run() {},
      queue() {},
      respond() {},
      cancel() {},
      compact: () => null,
    }
    const { lastFrame, stdin, unmount } = render(createElement(App, { feed }))
    stdin.write('/compact')
    await new Promise((r) => setTimeout(r, 30))
    stdin.write('\r')
    await new Promise((r) => setTimeout(r, 60))
    const frame = lastFrame() ?? ''
    unmount()
    expect(frame).toMatch(/无需压缩/)
  })
})
