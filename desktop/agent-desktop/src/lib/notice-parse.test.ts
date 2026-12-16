import { describe, expect, it } from 'vitest'
import {
  noticeFromErrorEvent,
  noticeFromInterruptEvent,
  noticeFromLegacyMeta,
  parseErrorEndpoint,
} from './notice-parse'

describe('noticeFromLegacyMeta', () => {
  it('parses retry lines and gives consecutive equal failures one key', () => {
    const first = noticeFromLegacyMeta(
      '模型请求中断（Post "https://api.example.com/v1/chat": reset），3s 后进行第 1/5 次重试',
    )
    const second = noticeFromLegacyMeta(
      '模型请求中断（Post "https://api.example.com/v1/chat": reset），6s 后进行第 2/5 次重试',
    )
    expect(first).toMatchObject({
      kind: 'llm-retry',
      severity: 'warn',
      data: {
        attempt: 1,
        maxAttempts: 5,
        delayMs: 3000,
        error: 'Post "https://api.example.com/v1/chat": reset',
        url: 'https://api.example.com/v1/chat',
      },
    })
    expect(second?.data?.attempt).toBe(2)
    expect(second?.key).toBe(first?.key)
  })

  it('maps run failed, empty response, non-stream and hard-limit lines', () => {
    expect(noticeFromLegacyMeta('run failed · Post "http://host/v1": 503', true)).toMatchObject({
      kind: 'llm-error',
      severity: 'error',
      final: true,
      data: { error: 'Post "http://host/v1": 503', url: 'http://host/v1', action: 'regenerate' },
    })
    expect(noticeFromLegacyMeta('模型没有返回任何内容（无文本）', true)).toMatchObject({
      kind: 'empty-response',
      severity: 'error',
      final: true,
      data: { action: 'open-model' },
    })
    expect(noticeFromLegacyMeta('上游未流式 · 整段 1200 字在 2.4s 后一次到达')).toMatchObject({
      kind: 'non-stream',
      severity: 'info',
      data: { chars: 1200, durationMs: 2400 },
    })
    expect(
      noticeFromLegacyMeta('上下文已达 90% 硬上限，但没有可压缩的内容；本轮继续。'),
    ).toMatchObject({ kind: 'context-warning', severity: 'warn' })
  })

  it('maps plugin, host-restart, tool-loop and generic fallbacks', () => {
    expect(noticeFromLegacyMeta('模块集未替换：bad module')).toMatchObject({
      kind: 'plugin',
      severity: 'warn',
      data: { error: 'bad module', source: 'plugin' },
    })
    expect(noticeFromLegacyMeta('(宿主中断：以上为已生成的部分回答)')).toMatchObject({
      kind: 'host-restart',
      severity: 'info',
    })
    expect(
      noticeFromLegacyMeta('上游连续 4 次返回了不完整的工具调用，已停止本轮。', true),
    ).toMatchObject({
      kind: 'tool-loop',
      severity: 'error',
      data: { stage: 'tools', action: 'regenerate' },
    })
    expect(
      noticeFromLegacyMeta('已达到本次运行的最大模型轮数（6）：工具已关闭', false),
    ).toMatchObject({
      kind: 'tool-loop',
      severity: 'warn',
      data: { stage: 'rounds' },
    })
    expect(noticeFromLegacyMeta('something odd happened', true)).toMatchObject({
      kind: 'generic',
      severity: 'error',
      final: true,
      data: { error: 'something odd happened' },
    })
    expect(noticeFromLegacyMeta('   ')).toBeNull()
  })
})

describe('legacy event notices', () => {
  it('builds error-event notices with actionable settings hint on auth failures', () => {
    const notice = noticeFromErrorEvent('401 Unauthorized https://api.example.com/v1')
    expect(notice).toMatchObject({
      kind: 'llm-error',
      severity: 'error',
      final: true,
      data: {
        error: '401 Unauthorized https://api.example.com/v1',
        url: 'https://api.example.com/v1',
        action: 'open-settings',
      },
    })
  })

  it('builds interrupt-event notices carrying the reason', () => {
    expect(noticeFromInterruptEvent('user_interrupt')).toMatchObject({
      kind: 'run-interrupted',
      severity: 'info',
      final: true,
      data: { reason: 'user_interrupt' },
    })
  })

  it('extracts endpoint urls without trailing punctuation', () => {
    expect(parseErrorEndpoint('see https://api.example.com/v1, then retry')).toBe(
      'https://api.example.com/v1',
    )
    expect(parseErrorEndpoint('none')).toBeUndefined()
  })
})
