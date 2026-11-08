/**
 * A node's conversation blob is the thing a restore writes back into a
 * session. Two mistakes are silent and expensive: saving a blob that cannot
 * fit the RPC frame (the response is dropped, the caller just times out), and
 * mistaking the web agent's shape for ours (its transcript depends on services
 * this host does not run).
 */
import { describe, expect, it } from 'vitest'
import {
  MAX_BLOB_BYTES,
  conversationSessionFile,
  encodeConversation,
  parseConversation,
} from './bdy-conversation.js'

const source = {
  sessionId: 'abcdefgh-1234',
  title: 'a chat',
  createdAt: 1000,
  workspaceRoot: '/tmp/p',
  messages: [{ role: 'user' as const, content: 'hi' }],
  blocks: [],
}

describe('encodeConversation', () => {
  it('round-trips through parseConversation', () => {
    const blob = encodeConversation(source)
    const parsed = parseConversation(JSON.parse(JSON.stringify(blob)))
    expect(parsed.kind).toBe('tui')
    if (parsed.kind !== 'tui') return
    expect(parsed.conversation.sessionId).toBe(source.sessionId)
    expect(parsed.conversation.llmMessages).toEqual(source.messages)
  })

  it('refuses a conversation that could not survive the frame', () => {
    const huge = {
      ...source,
      messages: [{ role: 'user' as const, content: 'x'.repeat(MAX_BLOB_BYTES + 16) }],
    }
    expect(() => encodeConversation(huge)).toThrow(/8 MiB/)
  })
})

describe('parseConversation', () => {
  it('recognises the web agent shape as foreign rather than ours', () => {
    expect(parseConversation({ llmMessages: [], uiMessages: [], checkpoint: null }).kind).toBe(
      'foreign',
    )
  })

  it('treats absent or malformed blobs as no conversation', () => {
    expect(parseConversation(null).kind).toBe('none')
    expect(parseConversation({ version: 1, source: 'tui', llmMessages: [] }).kind).toBe('none')
    expect(parseConversation({ version: 2, source: 'tui', llmMessages: [], blocks: [] }).kind).toBe(
      'none',
    )
  })
})

describe('conversationSessionFile', () => {
  it('writes a finished run so the restored turn is never resumed', () => {
    const blob = encodeConversation(source)
    const file = conversationSessionFile(blob, { id: 'new-id', workspaceRoot: '/tmp/p' })
    expect(file.meta.id).toBe('new-id')
    expect(file.meta.run?.status).toBe('done')
    expect(file.meta.title).toBe('a chat')
    expect(file.messages).toEqual(source.messages)
  })
})
