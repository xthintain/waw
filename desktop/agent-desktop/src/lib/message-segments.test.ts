import { describe, expect, it } from 'vitest'
import type { ChatMessage, FileChange, ToolCard } from '../types'
import {
  appendText,
  appendTool,
  ensureToolSegment,
  segmentsOf,
  setChangesMarker,
  setText,
  stripCompactNotes,
  textOf,
} from './message-segments'

function tool(id: string): ToolCard {
  return { id, name: 'shell::exec', description: '', status: 'done', args: '', result: '' }
}

const CHANGE: FileChange = { path: 'src/a.ts', added: 1, removed: 0 }

function message(patch: Partial<ChatMessage> = {}): ChatMessage {
  return { id: 'm1', role: 'assistant', text: '', tools: [], thinking: [], segments: [], ...patch }
}

function expectInvariant(m: ChatMessage): void {
  expect(m.text).toBe(textOf(m.segments ?? []))
}

describe('segmentsOf', () => {
  it('keeps explicit segments', () => {
    const segments = [{ kind: 'text' as const, text: 'A' }]
    expect(segmentsOf(message({ segments }))).toBe(segments)
  })

  it('falls back to the legacy tools → changes → text order', () => {
    const m = message({
      segments: undefined,
      text: '完成。',
      tools: [tool('t1')],
      changes: [CHANGE],
    })
    expect(segmentsOf(m)).toEqual([
      { kind: 'tool', id: 't1' },
      { kind: 'changes' },
      { kind: 'text', text: '完成。' },
    ])
  })
})

describe('appendText', () => {
  it('merges into the trailing text segment', () => {
    const m = appendText(appendText(message(), 'A'), 'B')
    expect(m.segments).toEqual([{ kind: 'text', text: 'AB' }])
    expect(m.text).toBe('AB')
    expectInvariant(m)
  })

  it('opens a new text run after a tool', () => {
    let m = appendText(message(), '先看文件。')
    m = appendTool(m, 't1')
    m = appendText(m, '读完了，开始改。')
    expect(m.segments).toEqual([
      { kind: 'text', text: '先看文件。' },
      { kind: 'tool', id: 't1' },
      { kind: 'text', text: '读完了，开始改。' },
    ])
    expect(m.text).toBe('先看文件。读完了，开始改。')
    expectInvariant(m)
  })

  it('does nothing for an empty string', () => {
    const m = message()
    expect(appendText(m, '')).toBe(m)
  })
})

describe('setText', () => {
  it('appends only the delta of a cumulative rewrite', () => {
    let m = appendText(message(), '先确认')
    m = setText(m, '先确认\n\n我按你的说法改一处')
    expect(m.segments).toEqual([{ kind: 'text', text: '先确认\n\n我按你的说法改一处' }])
    expect(m.text).toBe('先确认\n\n我按你的说法改一处')
    expectInvariant(m)
  })

  it('puts the new prose after a tool when the caller is cumulative', () => {
    let m = appendText(message(), 'A')
    m = appendTool(m, 't1')
    m = setText(m, 'AB')
    expect(m.segments).toEqual([
      { kind: 'text', text: 'A' },
      { kind: 'tool', id: 't1' },
      { kind: 'text', text: 'B' },
    ])
    expect(m.text).toBe('AB')
    expectInvariant(m)
  })

  it('replaces the prose when the rewrite is not an append', () => {
    let m = appendText(message(), 'A')
    m = appendText(m, 'B')
    m = setText(m, 'C')
    expect(m.segments).toEqual([{ kind: 'text', text: 'C' }])
    expect(m.text).toBe('C')
    expectInvariant(m)
  })

  it('is a no-op when the text is unchanged', () => {
    const m = appendText(message(), 'A')
    expect(setText(m, 'A')).toBe(m)
  })
})

describe('tool segments', () => {
  it('appends a tool once', () => {
    const m = appendTool(appendTool(message(), 't1'), 't1')
    expect(m.segments).toEqual([{ kind: 'tool', id: 't1' }])
  })

  it('ensureToolSegment is idempotent', () => {
    const m = ensureToolSegment(appendTool(message(), 't1'), 't1')
    expect(m.segments).toEqual([{ kind: 'tool', id: 't1' }])
  })
})

describe('setChangesMarker', () => {
  it('moves a repeated marker to the end instead of stacking', () => {
    let m = appendText(message(), 'A')
    m = setChangesMarker(m)
    m = appendText(m, 'B')
    expect(m.segments).toEqual([
      { kind: 'text', text: 'A' },
      { kind: 'changes' },
      { kind: 'text', text: 'B' },
    ])
    m = setChangesMarker(m)
    expect(m.segments).toEqual([
      { kind: 'text', text: 'A' },
      { kind: 'text', text: 'B' },
      { kind: 'changes' },
    ])
    expect(m.segments.filter((segment) => segment.kind === 'changes')).toHaveLength(1)
    expect(m.text).toBe('AB')
    expectInvariant(m)
  })
})

describe('stripCompactNotes', () => {
  it('removes earlier tips and drops the emptied segment', () => {
    let m = appendText(message(), '正文')
    m = appendTool(m, 't1')
    m = appendText(m, '\n（提示）已达 90% 硬上限，已同步压缩\n')
    m = stripCompactNotes(m)
    expect(m.segments).toEqual([
      { kind: 'text', text: '正文' },
      { kind: 'tool', id: 't1' },
    ])
    expect(m.text).toBe('正文')
    expectInvariant(m)
  })

  it('keeps prose around the tip', () => {
    const m = stripCompactNotes(
      appendText(message(), '正文\n（提示）已压缩上下文 · 412 条较早消息\n后续'),
    )
    expect(m.text).toBe('正文后续')
    expectInvariant(m)
  })
})
