import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LlmMessage } from '@waw/llm-compat'

import {
  replaceUserMessageText,
  trimBlocksToLastUserTurn,
  trimBlocksToUserTurnFromEnd,
  trimToLastUserTurn,
  trimToUserTurnFromEnd,
} from '../src/feed/session-turn.js'
import { sessionApi } from '../src/feed/api-session.js'
import { createSessionState, type SessionState } from '../src/feed/session-state.js'
import type { FeedCtx } from '../src/feed/api-context.js'
import type { Feed } from '../src/feed/types.js'
import type { SessionFile } from '../src/local/history.js'
import type { StreamBlock } from '../src/ui-state/model.js'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('session-turn edit/trim helpers', () => {
  it('replaces text on string and multimodal user messages while preserving non-text parts', () => {
    const plain = replaceUserMessageText({ role: 'user', content: 'old' }, 'new')
    expect(plain).toEqual({ role: 'user', content: 'new' })

    const img = { type: 'image_url' as const, image_url: { url: 'data:image/png;base64,abc' } }
    const multi = replaceUserMessageText(
      {
        role: 'user',
        content: [{ type: 'text', text: 'first' }, img, { type: 'text', text: 'second' }],
      },
      'edited',
    )
    expect(multi).toEqual({
      role: 'user',
      content: [{ type: 'text', text: 'edited' }, img],
    })

    const imageOnly = replaceUserMessageText({ role: 'user', content: [img] }, 'caption')
    expect(imageOnly).toEqual({
      role: 'user',
      content: [img, { type: 'text', text: 'caption' }],
    })
  })

  it('trims history to the target user turn from end and updates text without mutating inputs', () => {
    const img = { type: 'image_url' as const, image_url: { url: 'data:image/png;base64,xyz' } }
    const history: LlmMessage[] = [
      { role: 'user', content: 'u0' },
      { role: 'assistant', content: 'a0' },
      { role: 'user', content: [{ type: 'text', text: 'u1' }, img] },
      { role: 'assistant', content: 'a1' },
      { role: 'user', content: 'u2' },
      { role: 'assistant', content: 'a2' },
    ]

    expect(trimToUserTurnFromEnd(history, 0, 'u2-edit')).toEqual([
      ...history.slice(0, 4),
      { role: 'user', content: 'u2-edit' },
    ])
    expect(trimToUserTurnFromEnd(history, 1, 'u1-edit')).toEqual([
      history[0],
      history[1],
      { role: 'user', content: [{ type: 'text', text: 'u1-edit' }, img] },
    ])
    expect(trimToUserTurnFromEnd(history, 2, 'u0-edit')).toEqual([
      { role: 'user', content: 'u0-edit' },
    ])

    // Out-of-bounds, negative, and non-integer offsets return null.
    expect(trimToUserTurnFromEnd(history, 3, 'x')).toBeNull()
    expect(trimToUserTurnFromEnd(history, -1, 'x')).toBeNull()
    expect(trimToUserTurnFromEnd(history, 0.5, 'x')).toBeNull()

    // Existing helper stays compatible.
    expect(trimToLastUserTurn(history)).toEqual(history.slice(0, 5))
    expect(history[2]).toEqual({ role: 'user', content: [{ type: 'text', text: 'u1' }, img] })
  })

  it('trims transcript blocks by user turn offset and preserves attachments', () => {
    const attachment = {
      id: 'att-1',
      name: 'note.png',
      mime: 'image/png',
      size: 12,
      kind: 'image' as const,
    }
    const blocks: StreamBlock[] = [
      { kind: 'user', text: 'u0', attachments: [attachment] },
      { kind: 'text', text: 'a0' },
      { kind: 'user', text: 'u1' },
      { kind: 'text', text: 'a1' },
    ]

    expect(trimBlocksToUserTurnFromEnd(blocks, 1, 'u0-edited')).toEqual([
      { kind: 'user', text: 'u0-edited', attachments: [attachment] },
    ])
    expect(trimBlocksToUserTurnFromEnd(blocks, 0, 'u1-edited')).toEqual([
      blocks[0],
      blocks[1],
      { kind: 'user', text: 'u1-edited' },
    ])
    expect(trimBlocksToUserTurnFromEnd(blocks, 2, 'x')).toEqual([])
    expect(trimBlocksToUserTurnFromEnd(blocks, -1, 'x')).toEqual([])
    expect(trimBlocksToLastUserTurn(blocks)).toEqual(blocks.slice(0, 3))
    expect(blocks[0]).toEqual({ kind: 'user', text: 'u0', attachments: [attachment] })
  })
})

describe('sessionApi.editAndResend', () => {
  async function createHarness(state: SessionState) {
    const dir = await mkdtemp(join(tmpdir(), 'waw-edit-resend-'))
    dirs.push(dir)
    const callOrder: string[] = []
    const states = new Map<string, SessionState>([[state.id, state]])
    const run = vi.fn(() => {
      callOrder.push('run')
    })
    const cancel = vi.fn(() => {
      callOrder.push('cancel')
      state.controller?.abort()
    })
    const writeSessionFile = vi.fn(async (_file: SessionFile) => {
      callOrder.push('write')
    })
    const api = {
      run,
      cancel,
      writeSessionFile,
      session: vi.fn(async () => null),
    } as unknown as Feed
    const ctx = {
      api,
      cfg: { configDir: dir, workspaceRoot: dir },
      states,
      activeId: state.id,
      sessionSaveChain: Promise.resolve(),
      sessionConfig: () => undefined,
      emit: vi.fn(),
    } as unknown as FeedCtx
    return { feed: sessionApi(ctx), run, cancel, writeSessionFile, callOrder, state }
  }

  it('aborts any live run, trims history/blocks, persists trimmed snapshot, and calls run with suppressUserTurn', async () => {
    const state = createSessionState('s-edit')
    const img = { type: 'image_url' as const, image_url: { url: 'data:image/png;base64,img' } }
    const attachment = {
      id: 'att-1',
      name: 'shot.png',
      mime: 'image/png',
      size: 42,
      kind: 'image' as const,
    }
    state.manualTitle = 'Original Title'
    state.history = [
      { role: 'user', content: [{ type: 'text', text: 'first' }, img] },
      { role: 'assistant', content: 'reply 1' },
      { role: 'user', content: 'second' },
      { role: 'assistant', content: 'reply 2' },
    ]
    state.blocks = [
      { kind: 'user', text: 'first', attachments: [attachment] },
      { kind: 'text', text: 'reply 1' },
      { kind: 'user', text: 'second' },
      { kind: 'text', text: 'reply 2' },
    ]
    state.checkpoint = { requestId: 'req-1', status: 'running' }
    state.controller = new AbortController()
    state.done = Promise.resolve()

    const { feed, run, cancel, writeSessionFile, callOrder } = await createHarness(state)
    const outcome = await feed.editAndResend?.('s-edit', {
      prompt: '  first edited  ',
      userTurnFromEnd: 1,
      reasoningEffort: 'high',
    })

    expect(outcome).toBe('started')
    expect(state.abortReason).toBe('regenerate')
    expect(cancel).toHaveBeenCalledWith('s-edit')
    expect(callOrder).toEqual(['cancel', 'write', 'run'])
    expect(state.history).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'first edited' }, img] },
    ])
    expect(state.blocks).toEqual([
      { kind: 'user', text: 'first edited', attachments: [attachment] },
    ])
    expect(state.historyVersion).toBe(1)
    expect(state.checkpoint).toBeNull()

    expect(writeSessionFile).toHaveBeenCalledTimes(1)
    const saved = writeSessionFile.mock.calls[0]![0]
    expect(saved.meta.title).toBe('Original Title')
    expect(saved.meta.run).toBeUndefined()
    expect(saved.messages).toEqual(state.history)
    expect(saved.blocks).toEqual(state.blocks)

    expect(run).toHaveBeenCalledTimes(1)
    expect(run).toHaveBeenCalledWith('first edited', {
      sessionId: 's-edit',
      suppressUserTurn: true,
      reasoningEffort: 'high',
    })
    const forwardedOpts = run.mock.calls[0]![1] as Record<string, unknown>
    expect('userTurnFromEnd' in forwardedOpts).toBe(false)
    expect('prompt' in forwardedOpts).toBe(false)
  })

  it('returns nothing without aborting on invalid prompt or out-of-range offset', async () => {
    const state = createSessionState('s-noop')
    state.history = [{ role: 'user', content: 'only' }]
    state.blocks = [{ kind: 'user', text: 'only' }]
    state.controller = new AbortController()
    state.done = Promise.resolve()

    const { feed, run, cancel, writeSessionFile } = await createHarness(state)

    expect(await feed.editAndResend?.('s-noop', { prompt: '   ', userTurnFromEnd: 0 })).toBe(
      'nothing',
    )
    expect(cancel).not.toHaveBeenCalled()

    expect(await feed.editAndResend?.('s-noop', { prompt: 'ok', userTurnFromEnd: -1 })).toBe(
      'nothing',
    )
    expect(cancel).not.toHaveBeenCalled()

    expect(await feed.editAndResend?.('s-noop', { prompt: 'ok', userTurnFromEnd: 3 })).toBe(
      'nothing',
    )
    expect(run).not.toHaveBeenCalled()
    expect(writeSessionFile).not.toHaveBeenCalled()
  })
})
