/**
 * The replacement host answers the tool call the old process died inside.
 *
 * The crash leaves the assistant message (with its `host::restart` call) in the
 * JSONL and boot repair turns the open tool card into an error. The wake has to
 * finish that SAME call — a fresh user message would be a turn the model never
 * asked for, and an unanswered tool_call poisons every later request.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { kernelFeed as createFeed } from '../src/feed/feed.js'
import { createEchoLlm } from '../src/agent/echo-llm.js'

/**
 * Turns in this suite run on the deterministic echo double: a keyless host now
 * FAILS its turn instead of producing a demo reply, and these cases need a turn
 * that really calls a tool without touching the network.
 */
const kernelFeed = (config?: Parameters<typeof createFeed>[0]) =>
  createFeed(config, { llm: createEchoLlm() })
import { saveSession } from '../src/local/history.js'
import type { AgentEvent } from '../src/feed/events.js'
import type { AppConfig } from '../src/config/index.js'

const dirs: string[] = []

async function setup(): Promise<{ feed: ReturnType<typeof kernelFeed>; dir: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'waw-feed-restart-'))
  dirs.push(dir)
  const cfg: AppConfig = {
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
  return { feed: kernelFeed(cfg), dir }
}

afterEach(async () => {
  await Promise.all(
    dirs
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })),
  )
})

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 5_000): Promise<void> {
  const started = Date.now()
  while (!(await check())) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for condition')
    await wait(10)
  }
}

/** What a restart leaves after boot repair: an interrupted run, an errored card. */
async function saveDeadTurn(dir: string, id: string): Promise<void> {
  await saveSession(dir, {
    meta: {
      id,
      title: 'restart',
      createdAt: 1,
      updatedAt: 2,
      workspaceRoot: dir,
      run: { status: 'interrupted' },
    },
    messages: [
      { role: 'user', content: '重启一下宿主' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'call-restart',
            type: 'function',
            function: { name: 'host::restart', arguments: '{}' },
          },
        ],
      },
    ],
    blocks: [
      { kind: 'user', text: '重启一下宿主' },
      {
        kind: 'tool',
        name: 'host::restart',
        status: 'err',
        output: '(宿主重启，此工具未记录结果)',
      },
    ],
  })
}

describe('kernelFeed — wakeAfterRestart', () => {
  it('answers the dangling call, replaces the error card and continues', async () => {
    const { feed, dir } = await setup()
    await saveDeadTurn(dir, 'dead-turn')
    const events: AgentEvent[] = []
    feed.subscribe((e) => events.push(e))

    const outcome = await feed.wakeAfterRestart?.({
      sessionId: 'dead-turn',
      result: 'TUI 宿主已重启（pid 222）',
      elapsedMs: 1_500,
      instance: '222-2',
    })
    expect(outcome).toBe('started')

    await waitFor(() =>
      events.some((e) => e.type === 'state' && e.state === 'done' && e.sessionId === 'dead-turn'),
    )

    const opened = await feed.session?.('dead-turn')
    const restartBlocks = (opened?.blocks ?? []).filter(
      (block) => block.kind === 'tool' && block.name === 'host::restart',
    )
    expect(restartBlocks).toHaveLength(1)
    const card = restartBlocks[0]
    expect(card?.kind === 'tool' ? card.status : '').toBe('done')
    expect(card?.kind === 'tool' ? card.output : '').toContain('TUI 宿主已重启')

    const snapshot = await feed.sessionSnapshot?.('dead-turn')
    expect(
      snapshot?.messages.some(
        (message) =>
          message.role === 'tool' &&
          message.tool_call_id === 'call-restart' &&
          message.content.includes('TUI 宿主已重启'),
      ),
    ).toBe(true)
    // The wake continues the same turn: exactly one user message, no new one.
    expect(snapshot?.messages.filter((message) => message.role === 'user')).toHaveLength(1)

    await feed.dispose?.()
  })

  it('writes the report into the transcript so a reopen still shows it', async () => {
    const { feed, dir } = await setup()
    await saveDeadTurn(dir, 'persisted')
    await feed.wakeAfterRestart?.({
      sessionId: 'persisted',
      result: 'REPORT-MARKER',
      elapsedMs: 20,
      instance: 'i',
    })
    let raw = ''
    await waitFor(async () => {
      try {
        raw = await readFile(join(dir, 'sessions', 'persisted.jsonl'), 'utf8')
      } catch {
        raw = ''
      }
      return raw.includes('REPORT-MARKER')
    })
    expect(raw).toContain('REPORT-MARKER')
    await feed.dispose?.()
  })

  it('does nothing when the turn already finished', async () => {
    const { feed, dir } = await setup()
    await saveSession(dir, {
      meta: {
        id: 'finished',
        title: 'done',
        createdAt: 1,
        updatedAt: 2,
        workspaceRoot: dir,
        run: { status: 'done' },
      },
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'hello' },
      ],
      blocks: [],
    })
    expect(
      await feed.wakeAfterRestart?.({
        sessionId: 'finished',
        result: 'ignored',
        elapsedMs: 1,
        instance: 'i',
      }),
    ).toBe('nothing')
    await feed.dispose?.()
  })

  it('does nothing for an unknown conversation', async () => {
    const { feed } = await setup()
    expect(
      await feed.wakeAfterRestart?.({
        sessionId: 'never-seen',
        result: 'ignored',
        elapsedMs: 1,
        instance: 'i',
      }),
    ).toBe('nothing')
    await feed.dispose?.()
  })
})
