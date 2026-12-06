/**
 * 排队请求的文本与附件合并。
 *
 * 这条链路的 bug 是「气泡里有缩略图、模型只收到文字」：队列只存 text，drain 时
 * 也只用 text 拼 prompt。这里钉住合并规则——纯文字仍是字符串（与旧行为逐字
 * 一致），带图时变成 content parts，图片排在编号文本之后。
 */
import { describe, expect, it } from 'vitest'
import type { LlmUserContentPart } from '@waw/llm-compat'
import { buildQueuedPrompt } from './runner-support.js'
import type { QueuedUserInput } from './action-queue.js'

const image = (url: string): LlmUserContentPart => ({
  type: 'image_url',
  image_url: { url },
})

describe('buildQueuedPrompt', () => {
  it('merges plain text into one numbered string', () => {
    const out = buildQueuedPrompt([{ text: 'A' }, { text: 'B' }])
    expect(typeof out).toBe('string')
    expect(out).toContain('数量：2')
    expect(out).toContain('[排队请求 1] A')
    expect(out).toContain('[排队请求 2] B')
  })

  it('carries a queued image as content parts instead of dropping it', () => {
    const entry: QueuedUserInput = {
      text: '看这张图',
      content: [{ type: 'text', text: '看这张图' }, image('data:image/png;base64,AAA')],
    }
    const out = buildQueuedPrompt([entry])
    expect(Array.isArray(out)).toBe(true)
    const parts = out as LlmUserContentPart[]
    const text = parts.find((part) => part.type === 'text')
    expect(text).toBeTruthy()
    expect(text && 'text' in text ? text.text : '').toContain('[排队请求 1] 看这张图')
    expect(parts.filter((part) => part.type === 'image_url')).toHaveLength(1)
  })

  it('keeps the numbering when several entries carry images', () => {
    const out = buildQueuedPrompt([
      { text: 'one', content: [image('data:image/png;base64,1')] },
      { text: 'two' },
      { text: 'three', content: [image('data:image/png;base64,3')] },
    ]) as LlmUserContentPart[]
    const text = out.find((part) => part.type === 'text')
    const body = text && 'text' in text ? text.text : ''
    expect(body).toContain('[排队请求 1] one')
    expect(body).toContain('[排队请求 2] two')
    expect(body).toContain('[排队请求 3] three')
    expect(out.filter((part) => part.type === 'image_url')).toHaveLength(2)
  })

  it('uses the built content as the entry text when it is a string', () => {
    // The attachment mechanism folds non-image files into the text as path
    // lines; that richer text must reach the model, not the typed words.
    const out = buildQueuedPrompt([
      { text: '看看这个', content: '看看这个\n\n[用户附件]\n- a.log (text/plain)' },
    ])
    expect(typeof out).toBe('string')
    expect(out as string).toContain('[用户附件]')
    expect(out as string).toContain('[排队请求 1] 看看这个')
  })
})
