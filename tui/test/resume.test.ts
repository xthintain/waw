/**
 * Resuming a past session.
 *
 * The session files were written from the start, but nothing ever read them
 * back: `/resume` printed a hint and a restart always opened a blank welcome
 * panel, so a transcript on disk was unreachable from the app. These tests pin
 * the two halves — listing what can be resumed, and restoring one into the
 * blocks the stream draws.
 *
 * Restore rebuilds the DISPLAY transcript, not the model's memory: the saved
 * `blocks` are what the reader saw. Replaying them must not invent content, so
 * a block kind this build does not know is skipped rather than guessed at.
 */
import { describe, expect, it } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  saveSession,
  listSessions,
  loadSession,
  titleFrom,
  blocksFromMessages,
  repairedTranscript,
} from '../src/local/history.js'

const tmp = () => mkdtempSync(join(tmpdir(), 'waw-resume-'))

const session = (id: string, title: string, updatedAt: number, blocks: unknown[]) => ({
  meta: { id, title, createdAt: updatedAt - 1000, updatedAt, workspaceRoot: '/ws' },
  messages: [{ role: 'user' as const, content: title }],
  blocks: blocks as never,
})

describe('listSessions — newest first, ready to show', () => {
  it('returns the saved sessions ordered by most recent', async () => {
    const dir = tmp()
    await saveSession(dir, session('a', 'older', 1000, []))
    await saveSession(dir, session('b', 'newer', 2000, []))
    const list = await listSessions(dir)
    expect(list.map((m) => m.id)).toEqual(['b', 'a'])
  })

  it('returns an empty list rather than throwing when nothing was saved', async () => {
    expect(await listSessions(tmp())).toEqual([])
  })

  it('survives a corrupt file instead of losing the whole list', async () => {
    const dir = tmp()
    await saveSession(dir, session('good', 'fine', 1000, []))
    writeFileSync(join(dir, 'broken.jsonl'), 'not json at all\n')
    const list = await listSessions(dir)
    expect(list.map((m) => m.id)).toContain('good')
  })
})

describe('loadSession — the transcript comes back', () => {
  it('restores the blocks that were saved', async () => {
    const dir = tmp()
    const blocks = [
      { kind: 'user', text: 'hello' },
      { kind: 'text', text: 'hi there' },
    ]
    await saveSession(dir, session('a', 'hello', 1000, blocks))
    const loaded = await loadSession(dir, 'a')
    expect(loaded?.blocks).toEqual(blocks)
  })

  it('restores the meta and the message history', async () => {
    const dir = tmp()
    await saveSession(dir, session('a', 'the title', 1000, []))
    const loaded = await loadSession(dir, 'a')
    expect(loaded?.meta.title).toBe('the title')
    expect(loaded?.messages).toHaveLength(1)
  })

  it('returns null for an id that is not on disk', async () => {
    expect(await loadSession(tmp(), 'nope')).toBeNull()
  })
})

describe('repairedTranscript — old files kept messages but only the last run’s blocks', () => {
  it('rebuilds the earlier turns from messages and keeps saved blocks verbatim', () => {
    const messages = [
      { role: 'user' as const, content: 'first question' },
      { role: 'assistant' as const, content: 'first answer' },
      { role: 'user' as const, content: 'second question' },
    ]
    const saved = [
      { kind: 'user' as const, text: 'second question' },
      { kind: 'text' as const, text: 'second answer' },
    ]
    const out = repairedTranscript(messages, saved)
    expect(out).toEqual([
      { kind: 'user', text: 'first question' },
      { kind: 'text', text: 'first answer' },
      { kind: 'user', text: 'second question' },
      { kind: 'text', text: 'second answer' },
    ])
  })

  it('pairs tool results with the call that produced them', () => {
    const messages = [
      { role: 'user' as const, content: 'list files' },
      {
        role: 'assistant' as const,
        content: '',
        tool_calls: [
          {
            id: 'c1',
            function: {
              name: 'shell::exec',
              arguments: JSON.stringify({ command: 'ls', description: 'list files' }),
            },
          },
        ],
      },
      { role: 'tool' as const, tool_call_id: 'c1', content: 'a.txt' },
    ]
    expect(blocksFromMessages(messages)).toEqual([
      { kind: 'user', text: 'list files' },
      {
        kind: 'tool',
        name: 'shell::exec',
        status: 'done',
        note: 'ls',
        intent: 'list files',
        output: 'a.txt',
      },
    ])
  })

  it('recovers the patch of an apply-patch call from its arguments', () => {
    const patch = '--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-a\n+b'
    const messages = [
      { role: 'user' as const, content: 'change it' },
      {
        role: 'assistant' as const,
        content: '',
        tool_calls: [
          {
            id: 'c1',
            function: {
              name: 'cmd::apply_patch',
              arguments: JSON.stringify({ patch, description: 'change it' }),
            },
          },
        ],
      },
      { role: 'tool' as const, tool_call_id: 'c1', content: 'updated x.ts' },
    ]
    const tools = blocksFromMessages(messages).flatMap((b) => (b.kind === 'tool' ? [b] : []))
    expect(tools[0]).toMatchObject({ name: 'cmd::apply_patch', diff: patch })
  })
})

describe('titleFrom — the label a session is listed under', () => {
  it('uses the first line, trimmed and bounded', () => {
    expect(titleFrom('  fix the cursor bug  ')).toBe('fix the cursor bug')
    expect(titleFrom('a\nb')).toBe('a')
    expect(titleFrom('x'.repeat(80)).length).toBeLessThanOrEqual(40)
  })

  it('never returns an empty label', () => {
    expect(titleFrom('   ').length).toBeGreaterThan(0)
  })
})
