import { describe, expect, it } from 'vitest'
import {
  createNotice,
  markNoticeEmitted,
  noticeActionForError,
  noticeContextData,
  noticeKey,
  noticeMetaBlock,
  parseErrorEndpoint,
  wasNoticeEmitted,
} from './notice.js'

describe('notice helpers', () => {
  it('builds a compat meta block that keeps text and tones errors', () => {
    const notice = createNotice({
      kind: 'llm-error',
      severity: 'error',
      title: '运行失败',
      data: { error: 'boom' },
      final: true,
    })
    const block = noticeMetaBlock(notice, 'run failed · boom')
    expect(block).toMatchObject({
      kind: 'meta',
      metaKind: 'notice',
      text: 'run failed · boom',
      err: true,
      notice: { kind: 'llm-error', severity: 'error', title: '运行失败', final: true },
    })
    const warn = noticeMetaBlock(
      createNotice({ kind: 'llm-retry', severity: 'warn', data: { attempt: 1 } }),
      'retry',
    )
    expect(warn.kind === 'meta' && warn.err).toBeFalsy()
  })

  it('shares a stable key prefix per event family', () => {
    const a = noticeKey('retry')
    const b = noticeKey('retry')
    expect(a.startsWith('retry:')).toBe(true)
    expect(a).not.toBe(b)
  })

  it('extracts the endpoint from provider error text without rewriting it', () => {
    expect(parseErrorEndpoint('Post "https://api.example.com/v1/chat?x=1": dial tcp')).toBe(
      'https://api.example.com/v1/chat?x=1',
    )
    expect(parseErrorEndpoint('no endpoint here')).toBeUndefined()
  })

  it('fills endpoint context fields only when known', () => {
    expect(noticeContextData({ model: 'm1' }, 'Post "http://host/v1": fail')).toEqual({
      model: 'm1',
      url: 'http://host/v1',
    })
    expect(noticeContextData({}, 'plain error')).toEqual({})
  })

  it('suggests settings for auth errors and regenerate otherwise', () => {
    expect(noticeActionForError('401 Unauthorized · bad api key')).toBe('open-settings')
    expect(noticeActionForError('模型未配置 API Key')).toBe('open-settings')
    expect(noticeActionForError('502 Bad Gateway')).toBe('regenerate')
  })

  it('marks errors whose final notice was already emitted', () => {
    const err = new Error('upstream')
    expect(wasNoticeEmitted(err)).toBe(false)
    markNoticeEmitted(err)
    expect(wasNoticeEmitted(err)).toBe(true)
  })
})
