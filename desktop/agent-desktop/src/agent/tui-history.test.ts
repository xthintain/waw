/**
 * History replay must rebuild the same tool cards the live stream built — the
 * two-beat card included: the reasoning the kernel stamped on the block has to
 * survive the run→done merge.
 */
import { describe, expect, it } from 'vitest'
import { responseGroups } from '../lib/response-segments'
import { messagesFromTuiBlocks } from './tui-history'

describe('messagesFromTuiBlocks — reasoning beat', () => {
  it('keeps the kernel-stamped reasoning on the merged card', () => {
    const messages = messagesFromTuiBlocks([
      { kind: 'thinking', text: '先看 store，再改卡片。' },
      {
        kind: 'tool',
        name: 'fs::write_file',
        status: 'run',
        intent: '写入',
        thinking: '先看 store，再改卡片。',
        thinkingMs: 2400,
      },
      {
        kind: 'tool',
        name: 'fs::write_file',
        status: 'done',
        output: 'ok',
        thinking: '先看 store，再改卡片。',
        thinkingMs: 2400,
      },
    ])
    const tools = messages.flatMap((m) => m.tools)
    expect(tools).toHaveLength(1)
    expect(tools[0]).toMatchObject({
      status: 'done',
      thinking: '先看 store，再改卡片。',
      thinkingMs: 2400,
    })
  })

  it('opens a card without a beat when the block carried none', () => {
    const messages = messagesFromTuiBlocks([
      { kind: 'tool', name: 'fs::read_file', status: 'done', intent: '读文件', output: 'x' },
    ])
    expect(messages[0]?.tools[0]?.thinking).toBeUndefined()
  })
})

describe('messagesFromTuiBlocks — apply-patch diffs', () => {
  const PATCH = ['--- a/x.ts', '+++ b/x.ts', '@@ -1 +1 @@', '-a', '+b'].join('\n')

  it('keeps the patch when a run block is completed by its done block', () => {
    const messages = messagesFromTuiBlocks([
      { kind: 'tool', name: 'cmd::apply_patch', status: 'run', intent: '修改', diff: PATCH },
      {
        kind: 'tool',
        name: 'cmd::apply_patch',
        status: 'done',
        output: 'updated x.ts',
        diff: PATCH,
      },
    ])
    const tools = messages.flatMap((m) => m.tools)
    expect(tools).toHaveLength(1)
    expect(tools[0]).toMatchObject({ diff: PATCH })
  })

  it('keeps the patch on a standalone done card', () => {
    const messages = messagesFromTuiBlocks([
      {
        kind: 'tool',
        name: 'cmd::apply_patch',
        status: 'done',
        output: 'updated x.ts',
        diff: PATCH,
        diffTruncated: true,
      },
    ])
    expect(messages[0]?.tools[0]).toMatchObject({ diff: PATCH, diffTruncated: true })
  })
})

describe('messagesFromTuiBlocks — timeline', () => {
  it('keeps body text and the tools that follow it in arrival order', () => {
    const messages = messagesFromTuiBlocks([
      { kind: 'user', text: '开始' },
      { kind: 'text', text: 'A' },
      { kind: 'tool', name: 'shell::exec', status: 'run', note: 'pnpm test' },
      { kind: 'tool', name: 'shell::exec', status: 'done', output: 'ok' },
      { kind: 'text', text: 'B' },
      { kind: 'tool', name: 'fs::read_file', status: 'done', intent: '读文件', output: 'x' },
      { kind: 'text', text: 'C' },
    ])
    const assistant = messages.find((m) => m.role === 'assistant')
    expect(assistant?.text).toBe('ABC')
    expect(assistant?.tools).toHaveLength(2)
    expect(assistant?.segments).toEqual([
      { kind: 'text', text: 'A' },
      { kind: 'tool', id: assistant?.tools[0]?.id },
      { kind: 'text', text: 'B' },
      { kind: 'tool', id: assistant?.tools[1]?.id },
      { kind: 'text', text: 'C' },
    ])
    expect(assistant ? responseGroups(assistant).map((group) => group.kind) : []).toEqual([
      'text',
      'tools',
      'text',
      'tools',
      'text',
    ])
  })

  it('records one tool segment for a run/done pair', () => {
    const messages = messagesFromTuiBlocks([
      { kind: 'text', text: '先读文件。' },
      { kind: 'tool', name: 'fs::read_file', status: 'run', note: 'x.ts' },
      { kind: 'tool', name: 'fs::read_file', status: 'done', output: 'ok' },
    ])
    const assistant = messages[0]
    expect(assistant?.segments).toEqual([
      { kind: 'text', text: '先读文件。' },
      { kind: 'tool', id: assistant?.tools[0]?.id },
    ])
  })

  it('puts the change card where the tally arrived, not at the end', () => {
    const messages = messagesFromTuiBlocks([
      { kind: 'text', text: 'A' },
      {
        kind: 'meta',
        metaKind: 'file-edits',
        text: '改动文件：\n  src/a.ts  +1 -0',
        files: [{ path: 'src/a.ts', added: 1, removed: 0 }],
      },
      { kind: 'text', text: 'B' },
    ])
    const assistant = messages[0]
    expect(assistant?.segments?.map((segment) => segment.kind)).toEqual(['text', 'changes', 'text'])
  })

  it('rebuilds a compaction block as a structured card after the prose', () => {
    const messages = messagesFromTuiBlocks([
      { kind: 'text', text: '完成。' },
      {
        kind: 'meta',
        metaKind: 'compaction',
        text: '已压缩上下文 · 412 条较早消息 → 摘要 · 上下文 407k → 56k tokens',
      },
    ])
    const assistant = messages[0]
    expect(assistant?.text).toBe('完成。')
    expect(assistant?.text).not.toContain('（提示）')
    expect(assistant?.compactions).toHaveLength(1)
    expect(assistant?.compactions?.[0]?.droppedCount).toBe(412)
    expect(assistant?.segments?.map((segment) => segment.kind)).toEqual(['text', 'compaction'])
  })
})

describe('messagesFromTuiBlocks — change tally', () => {
  it('rebuilds the change card from the structured rows', () => {
    const messages = messagesFromTuiBlocks([
      { kind: 'user', text: '改一下' },
      { kind: 'text', text: '完成。' },
      {
        kind: 'meta',
        metaKind: 'file-edits',
        text: '改动文件：\n  src/a.ts  +12 -3',
        files: [{ path: 'src/a.ts', added: 12, removed: 3 }],
      },
    ])
    const assistant = messages.find((m) => m.role === 'assistant')
    expect(assistant?.changes).toEqual([{ path: 'src/a.ts', added: 12, removed: 3 }])
    expect(assistant?.text).toBe('完成。')
  })

  it('recovers the rows from a transcript written before the field existed', () => {
    const messages = messagesFromTuiBlocks([
      { kind: 'user', text: '改一下' },
      { kind: 'meta', text: '改动文件：\n  quiz/test bar.py  +254 -0\n  src/b.ts  +5 -3' },
    ])
    const assistant = messages.find((m) => m.role === 'assistant')
    expect(assistant?.changes).toEqual([
      { path: 'quiz/test bar.py', added: 254, removed: 0 },
      { path: 'src/b.ts', added: 5, removed: 3 },
    ])
    expect(assistant?.text ?? '').not.toContain('改动文件')
  })
})

describe('messagesFromTuiBlocks — parallel tool pairing', () => {
  it('pairs parallel run→done tool blocks by callId without leaving earlier calls running', () => {
    const messages = messagesFromTuiBlocks([
      { kind: 'user', text: '同时读两个文件' },
      { kind: 'tool', name: 'fs::read_file', status: 'run', callId: 'c1', note: 'a.ts' },
      { kind: 'tool', name: 'fs::read_file', status: 'run', callId: 'c2', note: 'b.ts' },
      {
        kind: 'tool',
        name: 'fs::read_file',
        status: 'done',
        callId: 'c1',
        note: 'a.ts',
        output: 'A',
        durationMs: 10,
      },
      {
        kind: 'tool',
        name: 'fs::read_file',
        status: 'done',
        callId: 'c2',
        note: 'b.ts',
        output: 'B',
        durationMs: 20,
      },
    ])
    const assistant = messages.find((m) => m.role === 'assistant')
    expect(assistant?.tools).toHaveLength(2)
    expect(assistant?.tools.map((t) => ({ status: t.status, result: t.result }))).toEqual([
      { status: 'done', result: 'A' },
      { status: 'done', result: 'B' },
    ])
  })
})
