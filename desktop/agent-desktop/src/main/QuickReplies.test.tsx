// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { isSlashQuickReplyValue } from './QuickReplies'

describe('isSlashQuickReplyValue (SEC-118)', () => {
  it('flags values that send() would dispatch as slash commands', () => {
    expect(isSlashQuickReplyValue('/compact')).toBe(true)
    expect(isSlashQuickReplyValue('/help now')).toBe(true)
    expect(isSlashQuickReplyValue('  /settings')).toBe(true)
    expect(isSlashQuickReplyValue('/tmp is full')).toBe(true)
  })

  it('allows ordinary replies and non-slash punctuation', () => {
    expect(isSlashQuickReplyValue('继续')).toBe(false)
    expect(isSlashQuickReplyValue('https://example.com')).toBe(false)
    expect(isSlashQuickReplyValue('a/b')).toBe(false)
    expect(isSlashQuickReplyValue('')).toBe(false)
  })
})
