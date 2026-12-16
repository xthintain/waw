import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { messagesFromTuiBlocks } from './tui-history'
import { dispatchTuiAgentEvent } from './tui-feed-map'
import type { Action } from '../store/actions'
import { appendNotice, appendText, textOf } from '../lib/message-segments'
import { responseGroups } from '../lib/response-segments'
import type { TuiFeedCtx } from './feed-types'

const readSource = (relative: string) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8')

describe('no plain notice prose in the desktop mapping layer', () => {
  it.each([
    './tui-feed-map.ts',
    './tui-history.ts',
    '../store/api.ts',
    '../store/session-mutations.ts',
  ])('%s never spells the old prose prefixes', (relative) => {
    const source = readSource(relative)
    expect(source).not.toContain('（提示）')
    expect(source).not.toContain('（错误）')
    expect(source).not.toContain('**[错误]**')
    expect(source).not.toContain('*[已中断')
  })

  it('keeps legacy meta out of text while merging consecutive retries on replay', () => {
    const messages = messagesFromTuiBlocks([
      { kind: 'user', text: 'hi' },
      { kind: 'text', text: '正文。' },
      {
        kind: 'meta',
        text: '模型请求中断（Post "http://host/v1": reset），3s 后进行第 1/5 次重试',
      },
      {
        kind: 'meta',
        text: '模型请求中断（Post "http://host/v1": reset），6s 后进行第 2/5 次重试',
      },
      { kind: 'meta', text: '模块集未替换：old module' },
      { kind: 'meta', err: true, text: '模型没有返回任何内容（无文本）' },
      { kind: 'text', text: '结尾。' },
    ])
    const assistant = messages.find((message) => message.role === 'assistant')!
    expect(assistant.text).toBe('正文。结尾。')
    expect(assistant.text).not.toContain('（提示）')
    expect(assistant.text).not.toContain('（错误）')
    const notices = assistant.notices ?? []
    const retries = notices.filter((notice) => notice.kind === 'llm-retry')
    expect(retries).toHaveLength(1)
    expect(retries[0]?.data).toMatchObject({ attempt: 2, maxAttempts: 5, delayMs: 6000 })
    expect(notices.some((notice) => notice.kind === 'plugin')).toBe(true)
    expect(notices.some((notice) => notice.kind === 'empty-response')).toBe(true)
    expect(assistant.segments?.map((segment) => segment.kind)).toEqual([
      'text',
      'notice',
      'notice',
      'notice',
      'text',
    ])
    expect(textOf(assistant.segments ?? [])).toBe(assistant.text)
  })

  it('routes structured notices through the live mapper and keeps text untouched', () => {
    const actions: Action[] = []
    const ctx: TuiFeedCtx = { sessionId: 's1', pendingTools: [] }
    dispatchTuiAgentEvent(
      {
        type: 'block',
        block: {
          kind: 'meta',
          metaKind: 'notice',
          text: '模型请求中断（reset），3s 后进行第 1/5 次重试',
          notice: {
            key: 'retry:demo',
            kind: 'llm-retry',
            severity: 'warn',
            title: '模型请求重试',
            data: { attempt: 1, maxAttempts: 5, delayMs: 3000, error: 'reset' },
            at: 1,
          },
        },
      },
      (action) => actions.push(action),
      ctx,
    )
    expect(actions).toContainEqual(
      expect.objectContaining({
        type: 'notice-upsert',
        sessionId: 's1',
        notice: expect.objectContaining({ key: 'retry:demo', kind: 'llm-retry' }),
      }),
    )
    expect(actions.some((action) => action.type === 'assistant-text-append')).toBe(false)
  })

  it('keeps message text equal to text segments and groups notices by arrival order', () => {
    let message = {
      id: 'm1',
      role: 'assistant' as const,
      text: '',
      tools: [],
      thinking: [],
      segments: [],
    }
    message = appendText(message, 'A')
    message = appendNotice(message, {
      key: 'n1',
      kind: 'context-warning',
      severity: 'warn',
      title: '上下文接近硬上限',
      at: 1,
    })
    message = appendNotice(message, {
      key: 'n1',
      kind: 'context-warning',
      severity: 'warn',
      title: '上下文接近硬上限',
      at: 2,
      data: { error: 'updated' },
    })
    message = appendText(message, 'B')
    expect(message.text).toBe('AB')
    expect(message.notices).toHaveLength(1)
    expect(message.notices?.[0]?.data?.error).toBe('updated')
    expect(responseGroups(message).map((group) => group.kind)).toEqual(['text', 'notice', 'text'])
  })
})
