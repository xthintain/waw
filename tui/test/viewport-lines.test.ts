// 视口行管线测试：块→segments / wrap（CJK 宽字符/硬拆/合并）/ 切片（钳制+补位）/ 截断 / 指纹缓存。
import { beforeEach, describe, expect, it } from 'vitest'
import type { Block, ToolBlock } from '../src/state/blocks.js'
import {
  blockLineCount,
  blockToSegments,
  buildViewportLines,
  clipLine,
  clipLineTail,
  resetViewportCacheForTest,
  sliceViewport,
  sliceWindowTop,
  wrapLines,
  wrapPlainText,
  type Line,
} from '../src/ui/viewport-lines.js'

beforeEach(() => {
  resetViewportCacheForTest()
})

/** 行 → 纯文本（断言辅助） */
function plain(lines: Line[]): string[] {
  return lines.map((l) => l.map((s) => s.text).join(''))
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

describe('blockToSegments', () => {
  it('user：前后全宽分页线 + 中间涂底色的 ❯ 正文（与输入行视觉隔离）', () => {
    const block = { id: 'a', kind: 'user', ts: 1, text: 'hi' } as const
    const lines = blockToSegments(block, 40)
    expect(lines).toHaveLength(3)
    expect(lines[0]).toEqual([{ text: '─'.repeat(40), dim: true, color: '#565f89' }])
    expect(lines[1]).toEqual([
      { text: '❯ ', color: '#7aa2f7', bg: '#292e42' },
      { text: 'hi', bg: '#292e42' },
    ])
    expect(lines[2]).toEqual([{ text: '─'.repeat(40), dim: true, color: '#565f89' }])
  })

  it('system info 带点，error 带 ✗', () => {
    const info = plain(
      blockToSegments({ id: 'b', kind: 'system', ts: 1, text: 'loaded', level: 'info' }, 40),
    )
    expect(info).toEqual(['· loaded'])
    const err = plain(
      blockToSegments({ id: 'c', kind: 'system', ts: 1, text: 'boom', level: 'error' }, 40),
    )
    expect(err).toEqual(['✗ boom'])
  })

  it('tool：头行（bullet+工具名+summary+状态耗时）+ 输出 ⎿ 行', () => {
    const block = toolBlock({ summary: 'pnpm -v', output: '7.5.0', elapsedMs: 1400 })
    const lines = plain(blockToSegments(block, 40))
    expect(lines[0]).toBe('● shell::exec pnpm -v  done · 1.4s')
    expect(lines[1]).toBe('  ⎿ 7.5.0')
  })

  it('hitl：⚑ 类型 + prompt 首行 + answer 追加', () => {
    const lines = plain(
      blockToSegments(
        {
          id: 'h',
          kind: 'hitl',
          ts: 1,
          prompt: 'Allow execution?\ncontext',
          hitlKind: 'shell_approval',
          answer: 'approve',
        },
        40,
      ),
    )
    expect(lines).toEqual(['⚑ shell_approval: Allow execution? (answer: approve)'])
  })
})

describe('wrapLines', () => {
  it('不超宽原样返回；空行保留', () => {
    const out = wrapLines([[{ text: 'hello world' }], [], [{ text: '你好' }]], 20)
    expect(plain(out)).toEqual(['hello world', '', '你好'])
  })

  it('拉丁按词折行：行尾空格丢弃、行首不带空格', () => {
    const out = wrapLines([[{ text: 'aaa bbb ccc' }]], 7)
    expect(plain(out)).toEqual(['aaa bbb', 'ccc'])
  })

  it('CJK 宽字符逐字断点且按显示宽度计数', () => {
    // '你好世界' 每字占 2 列：宽 5 → 每行 2 字
    const out = wrapLines([[{ text: '你好世界' }]], 5)
    expect(plain(out)).toEqual(['你好', '世界'])
  })

  it('CJK 与拉丁混排按词/字混合断', () => {
    // 8 列：'hello ' = 6 列，'你' 2 列 → 恰满；'好' 换行
    const out = wrapLines([[{ text: 'hello 你好' }]], 8)
    expect(plain(out)).toEqual(['hello 你', '好'])
  })

  it('超宽无空格词硬拆（长 URL/base64 不丢内容）', () => {
    const long = 'x'.repeat(10)
    const out = wrapLines([[{ text: long }]], 4)
    expect(plain(out)).toEqual(['xxxx', 'xxxx', 'xx'])
  })

  it('连续同风格 segment 合并成单 segment', () => {
    const line: Line = [
      { text: 'a', dim: true },
      { text: 'b', dim: true },
      { text: 'c', color: '#fff' },
    ]
    const out = wrapLines([line], 20)
    expect(out[0]).toHaveLength(2) // ab 合并 + c
    expect(out[0][0].text).toBe('ab')
  })

  it('wrapPlainText：\\n 拆行后再折行', () => {
    const out = wrapPlainText('ab\ncd', 10)
    expect(plain(out)).toEqual(['ab', 'cd'])
  })
})

describe('clipLine / clipLineTail', () => {
  it('clipLine 保头加 …，不超宽原样', () => {
    expect(plain([clipLine([{ text: 'abc' }], 10)])[0]).toBe('abc')
    const clipped = clipLine([{ text: 'abcdefgh' }], 5)
    expect(plain([clipped])[0]).toBe('abcd…')
  })

  it('clipLineTail 保尾加行首 …（输入行：光标恒在末尾）', () => {
    const line: Line = [{ text: '❯ ' }, { text: '0123456789' }]
    expect(plain([clipLineTail(line, 20)])[0]).toBe('❯ 0123456789')
    const out = clipLineTail(line, 6) // … + 5 列
    expect(plain([out])[0]).toBe('…56789')
  })
})

describe('sliceViewport', () => {
  const lines: Line[] = Array.from({ length: 20 }, (_, i) => [{ text: `L${i}` }])
  it('offset 0 跟随最新：取最后 height 行，不足补空行垫底（内容顶部对齐）', () => {
    const small: Line[] = [[{ text: 'only' }]]
    const out = sliceViewport(small, 0, 5)
    expect(out).toHaveLength(5)
    expect(plain(out)[0]).toBe('only')
    expect(out[4]).toEqual([])
  })

  it('offset > 0 回看历史；钳制到 max(0, total-height)', () => {
    // 20 行、高 10、offset 5 → 底在 15 → 视口 [5,15)
    expect(plain(sliceViewport(lines, 5, 10))).toEqual(
      Array.from({ length: 10 }, (_, i) => `L${5 + i}`),
    )
    // offset 超界钳制
    expect(plain(sliceViewport(lines, 999, 10))).toEqual(
      Array.from({ length: 10 }, (_, i) => `L${i}`),
    )
    // 内容不足高度时 offset 强制归零，底部补空行（旧存根向上翻页的顶对齐语义）
    const small: Line[] = [[{ text: 'a' }], [{ text: 'b' }]]
    const out = plain(sliceViewport(small, 3, 10))
    expect(out).toHaveLength(10)
    expect(out.slice(0, 2)).toEqual(['a', 'b'])
    expect(out[2]).toBe('')
  })
})

describe('sliceWindowTop（置顶锚定：问题钉视口顶，内容向下展开）', () => {
  const lines: Line[] = Array.from({ length: 20 }, (_, i) => [{ text: `L${i}` }])

  it('自 start 向下取 height 行；不足垫底（置顶块下方留白）', () => {
    const out = plain(sliceWindowTop(lines, 5, 4))
    expect(out).toEqual(['L5', 'L6', 'L7', 'L8'])
    const short = plain(sliceWindowTop(lines, 18, 5))
    expect(short).toEqual(['L18', 'L19', '', '', ''])
  })

  it('start 越界钳制到 [0, total]', () => {
    expect(plain(sliceWindowTop(lines, -5, 2))).toEqual(['L0', 'L1'])
    expect(plain(sliceWindowTop(lines, 999, 2))).toEqual(['', ''])
  })
})

describe('buildViewportLines（交换三态：实况全量 / 折叠存根 / 尾部懒加载）', () => {
  const user = (id: string, text = 'hi'): Block => ({ id, kind: 'user', ts: 1, text })

  /** 交换成员：question(3 行) + tool a(2 行) + tool b(3 行) = 总 8 行 */
  function exchangeBlocks(): Block[] {
    return [
      user('u1'),
      toolBlock({ id: 'a', summary: 'cmd1', output: 'o1' }),
      { ...toolBlock({ id: 'b', summary: 'cmd2', output: 'o2\nx2' }), separatorBefore: true },
    ]
  }

  it('实况（-1）：首 user 前系统块直渲染；交换全量 + 连续工具块分割线；ranges.hidden=0', () => {
    const blocks: Block[] = [
      { id: 'sys', kind: 'system', ts: 0, text: 'notice', level: 'info' },
      ...exchangeBlocks(),
    ]
    const { lines, ranges } = buildViewportLines(blocks, 40, { u1: -1 })
    const texts = plain(lines)
    expect(texts[0]).toBe('· notice')
    // 交换自 u1 起：分页线/❯/分页线 + a 头行/输出 + 分割线 + b 头行/输出×2
    expect(texts.slice(1)).toEqual([
      '─'.repeat(40),
      '❯ hi',
      '─'.repeat(40),
      '● shell::exec cmd1  done',
      '  ⎿ o1',
      '─'.repeat(40),
      '● shell::exec cmd2  done',
      '  ⎿ o2',
      '  ⎿ x2',
    ])
    expect(ranges.get('u1')).toEqual({ start: 1, end: 10, hidden: 0 })
  })

  it('折叠（0）：两行存根（问题底色行 + 摘要行），ranges.hidden = 交换总行数', () => {
    const { lines, ranges } = buildViewportLines(exchangeBlocks(), 40, {})
    const texts = plain(lines)
    expect(texts).toEqual(['❯ hi', '  ⋯ 8 lines · 2 tools · Ctrl+E expand'])
    expect(ranges.get('u1')).toEqual({ start: 0, end: 2, hidden: 8 })
  })

  it('折叠存根有总结时展示总结文本（run-controller 顺带任务回填）', () => {
    const { lines } = buildViewportLines(
      exchangeBlocks(),
      80,
      {},
      { u1: 'fixed the cursor off-by-one' },
    )
    expect(plain(lines)[1]).toBe('  ⋯ fixed the cursor off-by-one · Ctrl+E expand')
  })

  it('懒加载（>0）：自尾部物化 N 行 + ⋯ 标记行示出隐藏量（块边界可部分切片）', () => {
    // loaded 4：b 整块（含前置分割线）+ a 的尾 1 行 + 标记（隐藏 8-4=4）
    const { lines, ranges } = buildViewportLines(exchangeBlocks(), 40, { u1: 4 })
    const texts = plain(lines)
    expect(texts).toEqual([
      '  ⋯ +4 lines (scroll up to load · Ctrl+E collapse)',
      '  ⎿ o1',
      '─'.repeat(40),
      '● shell::exec cmd2  done',
      '  ⎿ o2',
      '  ⎿ x2',
    ])
    expect(ranges.get('u1')).toEqual({ start: 0, end: 6, hidden: 4 })
    // loaded ≥ 总量：全量物化（含问题带分页线与工具分割线），无标记
    const full = buildViewportLines(exchangeBlocks(), 40, { u1: 99 })
    expect(full.ranges.get('u1')).toEqual({ start: 0, end: 9, hidden: 0 })
    expect(plain(full.lines)[1]).toBe('❯ hi')
    expect(plain(full.lines).some((t) => t.includes('scroll up to load'))).toBe(false)
  })

  it('blockLineCount：单块折行数（用户块 = 分页线×2 + 折行正文）', () => {
    const u = user('u1')
    expect(blockLineCount(u, 40)).toBe(3)
    // 窄列正文折行：❯ hello world @10 列 → 2 行正文 + 2 分页线
    expect(blockLineCount(user('u1', 'hello world'), 10)).toBe(4)
  })

  it('指纹缓存：同参复用折行引用；released 原地突变失效重算', () => {
    const blocks: Block[] = [user('u1'), toolBlock({ id: 'a', output: 'some long output' })]
    const first = buildViewportLines(blocks, 80, { u1: -1 })
    const second = buildViewportLines(blocks, 80, { u1: -1 })
    // wrapBlock 缓存命中：工具块头行折行数组引用一致（问题带 3 行 → 头行在 index 3）
    expect(second.lines[3]).toBe(first.lines[3])
    // 原地释放（模拟 releaseOldOutputs）：指纹含 released/outputLen → 失效重算
    const tool = blocks[1] as ToolBlock
    tool.output = undefined
    tool.outputReleased = true
    const third = buildViewportLines(blocks, 80, { u1: -1 })
    expect(third.lines[3]).not.toBe(first.lines[3])
    expect(plain(third.lines).some((t) => t.includes('released'))).toBe(true)
  })
})
