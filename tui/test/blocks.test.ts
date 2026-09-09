// 块模型测试：截断 / 折叠预览 / 参数摘要 / 结果文本上限 / 输出释放窗口 / memory_sync hydrate。
import { describe, expect, it } from 'vitest'
import type { ToolDefinition } from '@waw/shared-types'
import {
  blocksFromSessionMessages,
  MAX_OUTPUT_CHARS,
  OUTPUT_RELEASE_AFTER,
  releaseOldOutputs,
  resolveToolSource,
  toolDisplayOutput,
  toolResultText,
  toolSummary,
  truncateLines,
  type Block,
  type ToolBlock,
} from '../src/state/blocks.js'

function lines(n: number): string {
  return Array.from({ length: n }, (_, i) => `line-${i}`).join('\n')
}

function toolBlock(overrides: Partial<ToolBlock> = {}): ToolBlock {
  return {
    id: 'c1',
    kind: 'tool',
    ts: 1,
    tool: 'shell::exec',
    status: 'ok',
    startedAt: 1,
    expanded: false,
    ...overrides,
  }
}

describe('truncateLines', () => {
  it('行数不超阈值返回原文且不标记截断', () => {
    const result = truncateLines(lines(10), 5, 5)
    expect(result.text).toBe(lines(10))
    expect(result.truncated).toBe(false)
    expect(result.totalLines).toBe(10)
  })

  it('超阈值保留 head+tail 并插入折叠标注行', () => {
    const result = truncateLines(lines(100), 20, 20)
    expect(result.truncated).toBe(true)
    expect(result.text).toContain('line-0')
    expect(result.text).toContain('line-99')
    expect(result.text).not.toContain('line-50')
    expect(result.text).toContain('⋯ +60 lines (collapsed)')
  })
})

describe('toolDisplayOutput', () => {
  it('released 块显示释放提示', () => {
    const block = toolBlock({ output: 'x', outputReleased: true })
    expect(toolDisplayOutput(block, true)).toContain('released')
  })

  it('折叠视图只保留尾部预览行', () => {
    const block = toolBlock({ output: lines(50) })
    const view = toolDisplayOutput(block, false)
    expect(view).toContain('line-49')
    expect(view).not.toContain('line-0')
  })

  it('展开视图 head+tail', () => {
    const block = toolBlock({ output: lines(100) })
    const view = toolDisplayOutput(block, true)
    expect(view).toContain('line-0')
    expect(view).toContain('line-99')
  })
})

describe('toolSummary', () => {
  it('按优先级键取首个有效字符串', () => {
    expect(toolSummary('shell::exec', { command: 'pnpm test' })).toBe('pnpm test')
    expect(toolSummary('web-search', { query: 'hello' })).toBe('hello')
  })

  it('换行压平 + 超长截断 80 字符', () => {
    expect(toolSummary('t', { command: 'a\nb' })).toBe('a b')
    const long = 'x'.repeat(90)
    const summary = toolSummary('t', { command: long })
    expect(summary).toHaveLength(81) // 80 + 省略号
    expect(summary?.endsWith('…')).toBe(true)
  })

  it('无匹配键返回 undefined', () => {
    expect(toolSummary('t', { unknown: 'x' })).toBeUndefined()
    expect(toolSummary('t', null)).toBeUndefined()
    expect(toolSummary('t', { command: '   ' })).toBeUndefined()
  })
})

describe('toolResultText', () => {
  it('拼接 content text 并超长截断', () => {
    const short = toolResultText({
      content: [
        { type: 'text', text: 'a' },
        { type: 'text', text: 'b' },
      ],
      isError: false,
    })
    expect(short).toBe('a\nb')

    const huge = 'x'.repeat(MAX_OUTPUT_CHARS + 5000)
    const text = toolResultText({ content: [{ type: 'text', text: huge }], isError: false })
    expect(text).toContain('chars (collapsed)')
    expect(text.length).toBeLessThan(huge.length)
  })
})

describe('releaseOldOutputs', () => {
  it('窗口外的工具块释放正文并推进游标；非工具块跳过', () => {
    const blocks: Block[] = []
    for (let i = 0; i < OUTPUT_RELEASE_AFTER + 10; i += 1) {
      if (i % 3 === 0) {
        blocks.push(toolBlock({ id: `c${i}`, output: `out-${i}` }))
      } else {
        blocks.push({ id: `b${i}`, kind: 'agent', ts: i, text: `t${i}` })
      }
    }
    const cursor = releaseOldOutputs(blocks, 0)
    releaseOldOutputs(blocks, cursor)
    const released = blocks.filter(
      (b) => b.kind === 'tool' && b.outputReleased && b.output === undefined,
    )
    expect(released.length).toBeGreaterThan(0)
    // 最新的工具块仍在窗口内未释放
    const lastTool = [...blocks].reverse().find((b) => b.kind === 'tool') as ToolBlock
    expect(lastTool.outputReleased ?? false).toBe(false)
  })

  it('块数不足窗口时不释放且游标不动', () => {
    const blocks: Block[] = [
      toolBlock({ id: 'c1', output: 'keep' }),
      { id: 'b1', kind: 'user', ts: 1, text: 'hi' },
    ]
    const cursor = releaseOldOutputs(blocks, 0)
    expect(cursor).toBe(0)
    expect((blocks[0] as ToolBlock).output).toBe('keep')
  })
})

describe('ToolBlock 工具源插件（pluginId/pluginName）', () => {
  it('toolBlockFromRun 从 catalog 填充插件源；无源字段不填充', () => {
    const catalog = {
      'fs::read_file': {
        name: 'fs::read_file',
        inputSchema: { type: 'object', properties: {} },
        pluginId: 'filesystem',
        pluginName: 'fs2',
      },
      'shell::exec': { name: 'shell::exec', inputSchema: { type: 'object', properties: {} } },
    } as Record<string, ToolDefinition>
    const messages = [
      {
        id: 'm1',
        role: 'assistant',
        text: '',
        createdAt: '2026-09-07T00:00:00Z',
        blocks: [
          {
            kind: 'tool',
            run: {
              callId: 'c1',
              tool: 'fs::read_file',
              args: { path: 'a' },
              status: 'ok',
              startedAt: 1,
              finishedAt: 2,
              result: { content: [{ type: 'text', text: 'ok' }], isError: false },
            },
          },
          {
            kind: 'tool',
            run: {
              callId: 'c2',
              tool: 'shell::exec',
              args: {},
              status: 'ok',
              startedAt: 3,
              finishedAt: 4,
              result: { content: [{ type: 'text', text: 'ok' }], isError: false },
            },
          },
        ],
      },
    ] as never
    const blocks = blocksFromSessionMessages(messages, catalog)
    const tools = blocks.filter((b) => b.kind === 'tool')
    expect(tools[0]).toMatchObject({
      tool: 'fs::read_file',
      pluginId: 'filesystem',
      pluginName: 'fs2',
    })
    expect((tools[1] as ToolBlock).pluginId).toBeUndefined()
    expect((tools[1] as ToolBlock).pluginName).toBeUndefined()
  })

  it('resolveToolSource：有插件字段取两字段；无/未知目录返回 undefined', () => {
    const catalog = {
      'fs::read_file': {
        name: 'fs::read_file',
        inputSchema: { type: 'object', properties: {} },
        pluginId: 'filesystem',
        pluginName: 'fs2',
      },
    } as Record<string, ToolDefinition>
    expect(resolveToolSource(catalog, 'fs::read_file')).toEqual({
      pluginId: 'filesystem',
      pluginName: 'fs2',
    })
    expect(resolveToolSource(catalog, 'nope')).toBeUndefined()
    expect(resolveToolSource({}, 'fs::read_file')).toBeUndefined()
  })
})

describe('blocksFromSessionMessages', () => {
  it('user/assistant/tool 块转换 + 连续工具块加分割线标记', () => {
    const messages = [
      { id: 'm1', role: 'user', text: '帮我跑测试', createdAt: '2026-09-07T00:00:00Z' },
      {
        id: 'm2',
        role: 'assistant',
        text: '好的',
        createdAt: '2026-09-07T00:00:01Z',
        blocks: [
          { kind: 'thinking', text: '想想…' },
          { kind: 'text', text: '好的' },
          {
            kind: 'tool',
            run: {
              callId: 'c1',
              tool: 'shell::exec',
              args: { command: 'pnpm test' },
              status: 'ok',
              startedAt: 1,
              finishedAt: 2,
              result: { content: [{ type: 'text', text: 'passed' }], isError: false },
            },
          },
          {
            kind: 'tool',
            run: {
              callId: 'c2',
              tool: 'web-search',
              args: { query: 'ink 7' },
              status: 'error',
              startedAt: 3,
              finishedAt: 4,
              result: { content: [{ type: 'text', text: 'timeout' }], isError: true },
            },
          },
        ],
      },
    ] as never
    const blocks = blocksFromSessionMessages(messages)
    expect(blocks.map((b) => b.kind)).toEqual(['user', 'thinking', 'agent', 'tool', 'tool'])
    const tools = blocks.filter((b) => b.kind === 'tool')
    expect(tools[0]).toMatchObject({ tool: 'shell::exec', status: 'ok', summary: 'pnpm test' })
    expect(tools[1]).toMatchObject({ tool: 'web-search', status: 'error' })
    // 第二个工具块带分割线标记（用户设定：工具调用之间明确分割）
    expect((tools[1] as ToolBlock).separatorBefore).toBe(true)
    expect((tools[0] as ToolBlock).separatorBefore).toBeUndefined()
  })
})
