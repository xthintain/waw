/**
 * `feed.queue` 把附件真正解析进队列。
 *
 * 这是「气泡有缩略图、模型只收到文字」那条链路里唯一没有单测的一段：路由把
 * attachmentIds 传进来之后，feed 要负责把它换成 TurnAttachment 并跑一次
 * `inputEnrich`（图片内联成 image_url、其它文件折成路径行）。这里用一个最小
 * FeedCtx 桩钉住三件事：
 *
 *  1. 文本先入队、附件随后补上（快 drain 也不会漏图）；
 *  2. `inputEnrich` 产出的 content 落到队列条目上；
 *  3. 解析期间队列拒绝被 drain（`beginAttach/endAttach` 的占位保护）。
 */
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { saveAttachment } from '../local/attachments.js'
import { ActionQueue } from '../agent/action-queue.js'
import { createSessionState } from './session-state.js'
import { runApi } from './api-run.js'
import type { FeedCtx } from './api-context.js'
import type { Feed } from './types.js'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64',
)

/** 最小 FeedCtx：只有 queue 这条路径真正用到的字段。 */
function harness(options: { content?: boolean } = {}) {
  const queue = new ActionQueue()
  const state = createSessionState('s1')
  state.queue = queue
  const states = new Map([[state.id, state]])
  const emit = vi.fn()
  const inputEnrich = vi.fn(async (input: { prompt: string }) =>
    options.content === false
      ? input
      : { ...input, content: [{ type: 'text', text: input.prompt }] },
  )
  const ctx = {
    states,
    activeState: () => state,
    stateForCall: (id?: string) => (id ? (states.get(id) ?? state) : state),
    emit,
    cfg: { configDir: '' },
    kernel: { pipelines: { inputEnrich: { run: inputEnrich } } },
  } as unknown as FeedCtx
  const api = runApi(ctx) as Feed
  return { api, queue, state, emit, inputEnrich, ctx }
}

describe('feed.queue with attachment ids', () => {
  it('keeps the attachment and the built content on the drained entry', async () => {
    const configDir = await mkdtemp(join(tmpdir(), 'waw-feed-queue-'))
    const { attachment } = await saveAttachment(configDir, {
      filename: 'shot.png',
      contentType: 'image/png',
      data: PNG,
    })
    const { api, queue, emit, inputEnrich, ctx } = harness()
    ;(ctx.cfg as { configDir: string }).configDir = configDir

    api.queue('看这张图', 's1', [attachment.id])
    // The ack is immediate and honest: the text is already in the queue.
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'queued', text: '看这张图' }),
      's1',
      undefined,
    )
    // Draining during the resolve would lose the image, so the guard refuses it.
    expect(queue.dequeue()).toEqual([])
    let drained: ReturnType<ActionQueue['dequeue']> = []
    await vi.waitFor(() => {
      drained = queue.dequeue()
      expect(drained).toHaveLength(1)
    })
    const [entry] = drained
    expect(entry?.text).toBe('看这张图')
    expect(entry?.attachments?.map((file) => file.filename)).toEqual(['shot.png'])
    expect(entry?.attachments?.[0]?.path).toBe(attachment.path)
    // Same seam as a normal turn, so a disabled attachment module means text only.
    expect(inputEnrich).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: '看这张图', attachments: [expect.anything()] }),
    )
    expect(entry?.content).toEqual([{ type: 'text', text: '看这张图' }])
  })

  it('leaves content undefined when the attachment mechanism is off', async () => {
    const configDir = await mkdtemp(join(tmpdir(), 'waw-feed-queue-'))
    const { attachment } = await saveAttachment(configDir, {
      filename: 'notes.txt',
      contentType: 'text/plain',
      data: Buffer.from('hello'),
    })
    const { api, queue, ctx } = harness({ content: false })
    ;(ctx.cfg as { configDir: string }).configDir = configDir

    api.queue('读一下', 's1', [attachment.id])
    let drained: ReturnType<ActionQueue['dequeue']> = []
    await vi.waitFor(() => {
      drained = queue.dequeue()
      expect(drained).toHaveLength(1)
    })
    // The file row still rides along (the transcript draws its chip), only the
    // model-facing content is absent — exactly like a normal turn.
    expect(drained[0]?.attachments).toHaveLength(1)
    expect(drained[0]?.content).toBeUndefined()
  })

  it('queues the text even when no id resolves', async () => {
    const configDir = await mkdtemp(join(tmpdir(), 'waw-feed-queue-'))
    const { api, queue, ctx } = harness()
    ;(ctx.cfg as { configDir: string }).configDir = configDir

    api.queue('没有附件', 's1', ['f'.repeat(64)])
    let drained: ReturnType<ActionQueue['dequeue']> = []
    await vi.waitFor(() => {
      drained = queue.dequeue()
      expect(drained).toHaveLength(1)
    })
    expect(drained[0]).toEqual({ text: '没有附件' })
  })
})
