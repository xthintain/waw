import { describe, expect, it } from 'vitest'
import type { ChatMessage, FileChange, ToolCard } from '../types'
import { responseGroups } from './response-segments'

function tool(id: string): ToolCard {
  return { id, name: 'shell::exec', description: '', status: 'done', args: '', result: '' }
}

const CHANGE: FileChange = { path: 'src/a.ts', added: 1, removed: 0 }

function message(patch: Partial<ChatMessage> = {}): ChatMessage {
  return { id: 'm1', role: 'assistant', text: '', tools: [], thinking: [], segments: [], ...patch }
}

function kinds(m: ChatMessage): string[] {
  return responseGroups(m).map((group) => group.kind)
}

describe('responseGroups', () => {
  it('keeps text, then the tools that follow it', () => {
    const m = message({
      text: 'AB',
      tools: [tool('t1'), tool('t2')],
      segments: [
        { kind: 'text', text: 'A' },
        { kind: 'tool', id: 't1' },
        { kind: 'tool', id: 't2' },
        { kind: 'text', text: 'B' },
      ],
    })
    const groups = responseGroups(m)
    expect(groups.map((group) => group.kind)).toEqual(['text', 'tools', 'text'])
    expect(groups[1]).toMatchObject({ tools: [{ id: 't1' }, { id: 't2' }] })
  })

  it('breaks a batch when body text arrives between calls', () => {
    const m = message({
      text: 'AB',
      tools: [tool('t1'), tool('t2')],
      segments: [
        { kind: 'tool', id: 't1' },
        { kind: 'text', text: 'A' },
        { kind: 'tool', id: 't2' },
        { kind: 'text', text: 'B' },
      ],
    })
    expect(kinds(m)).toEqual(['tools', 'text', 'tools', 'text'])
  })

  it('keeps the common tools → final summary layout', () => {
    const m = message({
      text: '完成。',
      tools: [tool('t1')],
      segments: [
        { kind: 'tool', id: 't1' },
        { kind: 'text', text: '完成。' },
      ],
    })
    expect(kinds(m)).toEqual(['tools', 'text'])
  })

  it('coalesces adjacent text segments', () => {
    const m = message({
      text: 'AB',
      segments: [
        { kind: 'text', text: 'A' },
        { kind: 'text', text: 'B' },
      ],
    })
    expect(responseGroups(m)).toEqual([{ kind: 'text', key: 'text-0', text: 'AB' }])
  })

  it('places the change card at its marker', () => {
    const m = message({
      text: 'AB',
      tools: [tool('t1')],
      changes: [CHANGE],
      segments: [
        { kind: 'text', text: 'A' },
        { kind: 'tool', id: 't1' },
        { kind: 'changes' },
        { kind: 'text', text: 'B' },
      ],
    })
    expect(kinds(m)).toEqual(['text', 'tools', 'changes', 'text'])
  })

  it('skips the change marker when there is no card', () => {
    const m = message({
      text: 'A',
      segments: [{ kind: 'changes' }, { kind: 'text', text: 'A' }],
    })
    expect(kinds(m)).toEqual(['text'])
  })

  it('skips a tool id that has no card', () => {
    const m = message({
      segments: [
        { kind: 'tool', id: 'missing' },
        { kind: 'text', text: 'A' },
      ],
    })
    expect(kinds(m)).toEqual(['text'])
  })

  it('renders an unreferenced card without displacing the final summary', () => {
    const m = message({
      text: '总结',
      tools: [tool('t1')],
      segments: [{ kind: 'text', text: '总结' }],
    })
    expect(kinds(m)).toEqual(['tools', 'text'])
  })

  it('falls back to the legacy order without segments', () => {
    const m = message({
      segments: undefined,
      text: '完成。',
      tools: [tool('t1')],
      changes: [CHANGE],
    })
    expect(kinds(m)).toEqual(['tools', 'changes', 'text'])
  })

  it('returns nothing for an empty message', () => {
    expect(responseGroups(message())).toEqual([])
  })
})
