// 终端布局数学测试：宽度断点 / 满屏帧高度预算 / HITL 弹层行数。
import { describe, expect, it } from 'vitest'
import {
  buildRuler,
  chromeBreakpoint,
  frameLayout,
  hitlFrameLines,
  slashHintFrameLines,
  STREAM_TAIL_MAX,
  TOPBAR_LINES,
} from '../src/ui/layout.js'

describe('chromeBreakpoint（渐进显隐：窄 → 词标+分支，宽 → 全量）', () => {
  it('全量：≥78 列副标/ahead/ctx 全开', () => {
    expect(chromeBreakpoint(90)).toEqual({ subtitle: true, ahead: true, ctx: true })
    expect(chromeBreakpoint(78)).toEqual({ subtitle: true, ahead: true, ctx: true })
  })

  it('中档：64–77 列 → 有副标与 ctx，无 ahead', () => {
    expect(chromeBreakpoint(70)).toEqual({ subtitle: true, ahead: false, ctx: true })
  })

  it('窄档：56–63 列 → 无副标无 ahead，仍有 ctx', () => {
    expect(chromeBreakpoint(60)).toEqual({ subtitle: false, ahead: false, ctx: true })
  })

  it('极窄：<56 列只剩分支（词标仍在）', () => {
    expect(chromeBreakpoint(45)).toEqual({ subtitle: false, ahead: false, ctx: false })
  })
})

describe('frameLayout（满屏帧预算：顶栏+视口+钉固区 == rows）', () => {
  it('空闲态：无尾巴，视口吃满剩余（除固定 chrome）', () => {
    // 30 行：2 顶栏 + 1 输入 + 1 状态 → 视口 26
    expect(
      frameLayout(30, {
        hintLines: 0,
        toolActive: false,
        hitlLines: 0,
        streaming: false,
        pinnedLines: 0,
        hubOpen: false,
      }),
    ).toEqual({ tailMax: 0, viewportH: 26 })
  })

  it('流式态（无置顶）：尾巴优先吃 available，视口让位但可归零', () => {
    const b = frameLayout(30, {
      hintLines: 0,
      toolActive: true,
      hitlLines: 0,
      streaming: true,
      pinnedLines: 0,
      hubOpen: false,
    })
    // available = 30 - 4 - 1 = 25；尾巴上限 50 → 25 全给尾巴，视口 0
    expect(b).toEqual({ tailMax: 25, viewportH: 0 })
  })

  it('置顶期：视口保底容纳置顶块，尾巴让位（回答在问题下方展开）', () => {
    // 30 行：available 26，置顶块 5 行 → 尾巴 ≤ 21，视口 ≥ 5
    const b = frameLayout(30, {
      hintLines: 0,
      toolActive: false,
      hitlLines: 0,
      streaming: true,
      pinnedLines: 5,
      hubOpen: false,
    })
    expect(b).toEqual({ tailMax: 21, viewportH: 5 })
    // 大终端：尾巴封顶后余量仍归视口（置顶块下方能看更多历史）
    const big = frameLayout(120, {
      hintLines: 0,
      toolActive: false,
      hitlLines: 0,
      streaming: true,
      pinnedLines: 3,
      hubOpen: false,
    })
    expect(big.tailMax).toBe(STREAM_TAIL_MAX)
    expect(big.viewportH).toBe(120 - 4 - STREAM_TAIL_MAX)
  })

  it('置顶块超过 available：按 available 截断，尾巴归零', () => {
    // 12 行：available = 12-4 = 8，置顶块 10 行 → 视口 8（放不下整块按屏截断）、尾巴 0
    const b = frameLayout(12, {
      hintLines: 0,
      toolActive: false,
      hitlLines: 0,
      streaming: true,
      pinnedLines: 10,
      hubOpen: false,
    })
    expect(b).toEqual({ tailMax: 0, viewportH: 8 })
  })

  it('大终端：尾巴封顶 STREAM_TAIL_MAX，其余归视口', () => {
    const b = frameLayout(120, {
      hintLines: 0,
      toolActive: false,
      hitlLines: 0,
      streaming: true,
      pinnedLines: 0,
      hubOpen: false,
    })
    expect(b.tailMax).toBe(STREAM_TAIL_MAX)
    expect(b.viewportH).toBe(120 - 4 - STREAM_TAIL_MAX)
  })

  it('覆盖与 hint 全开：available 收缩，绝不小于 0', () => {
    // 12 行：2+1+1+1(hint) + 1(工具) + 7(HITL) = 13 > 12 → available 0
    const b = frameLayout(12, {
      hintLines: 1,
      toolActive: true,
      hitlLines: 7,
      streaming: true,
      pinnedLines: 0,
      hubOpen: false,
    })
    expect(b).toEqual({ tailMax: 0, viewportH: 0 })
  })

  it('总高恒等式：各态相加 == max(rows, 固定+覆盖)（极端小屏钉固区可整体溢出，Ink 兜底）', () => {
    const cases: Array<Parameters<typeof frameLayout>[1] & { rows: number }> = [
      {
        rows: 30,
        hintLines: 0,
        toolActive: false,
        hitlLines: 0,
        streaming: false,
        pinnedLines: 0,
        hubOpen: false,
      },
      {
        rows: 30,
        hintLines: 0,
        toolActive: true,
        hitlLines: 0,
        streaming: true,
        pinnedLines: 0,
        hubOpen: false,
      },
      {
        rows: 30,
        hintLines: 0,
        toolActive: true,
        hitlLines: 0,
        streaming: true,
        pinnedLines: 0,
        hubOpen: true,
      },
      {
        rows: 50,
        hintLines: 1,
        toolActive: true,
        hitlLines: 7,
        streaming: true,
        pinnedLines: 4,
        hubOpen: false,
      },
      {
        rows: 50,
        hintLines: 0,
        toolActive: true,
        hitlLines: 0,
        streaming: true,
        pinnedLines: 0,
        hubOpen: true,
      },
      {
        rows: 12,
        hintLines: 1,
        toolActive: true,
        hitlLines: 7,
        streaming: true,
        pinnedLines: 6,
        hubOpen: false,
      },
    ]
    for (const c of cases) {
      const { rows, ...opts } = c
      const b = frameLayout(rows, opts)
      const fixedOverlay = (opts.toolActive ? 1 : 0) + opts.hitlLines
      const total = TOPBAR_LINES + b.viewportH + b.tailMax + fixedOverlay + 1 + 1 + opts.hintLines
      expect(total).toBe(Math.max(rows, TOPBAR_LINES + 1 + 1 + opts.hintLines + fixedOverlay))
    }
  })
})

describe('frameLayout hubOpen（面板期：尾巴强制让位，视口吃满）', () => {
  it('hubOpen 且流式：tailMax 恒 0、viewportH 不变（streaming 参数忽略等价）', () => {
    // 与 hubOpen:false + streaming:false 完全等价
    const hub = frameLayout(30, {
      hintLines: 0,
      toolActive: true,
      hitlLines: 0,
      streaming: true,
      pinnedLines: 0,
      hubOpen: true,
    })
    const ref = frameLayout(30, {
      hintLines: 0,
      toolActive: true,
      hitlLines: 0,
      streaming: false,
      pinnedLines: 0,
      hubOpen: false,
    })
    expect(hub).toEqual({ tailMax: 0, viewportH: 25 })
    expect(hub).toEqual(ref)
  })

  it('hubOpen 不改变「总高恒等式」：仍然各态相加 == rows', () => {
    const cases: Array<Parameters<typeof frameLayout>[1] & { rows: number }> = [
      {
        rows: 30,
        hintLines: 0,
        toolActive: false,
        hitlLines: 0,
        streaming: true,
        pinnedLines: 0,
        hubOpen: true,
      },
      {
        rows: 50,
        hintLines: 1,
        toolActive: true,
        hitlLines: 7,
        streaming: true,
        pinnedLines: 4,
        hubOpen: true,
      },
      {
        rows: 12,
        hintLines: 1,
        toolActive: true,
        hitlLines: 7,
        streaming: true,
        pinnedLines: 6,
        hubOpen: true,
      },
    ]
    for (const c of cases) {
      const { rows, ...opts } = c
      const b = frameLayout(rows, opts)
      const fixedOverlay = (opts.toolActive ? 1 : 0) + opts.hitlLines
      const total = TOPBAR_LINES + b.viewportH + b.tailMax + fixedOverlay + 1 + 1 + opts.hintLines
      expect(total).toBe(Math.max(rows, TOPBAR_LINES + 1 + 1 + opts.hintLines + fixedOverlay))
    }
  })
})

describe('frameLayout slashHint（候选层钉固 1 行，与 toolActive 同列）', () => {
  it('slashHint 占 1 行 → viewportH -1，总高不变', () => {
    const base = frameLayout(30, {
      hintLines: 0,
      toolActive: false,
      hitlLines: 0,
      streaming: false,
      pinnedLines: 0,
      hubOpen: false,
    })
    const withHint = frameLayout(30, {
      hintLines: 0,
      toolActive: false,
      hitlLines: 0,
      streaming: false,
      pinnedLines: 0,
      hubOpen: false,
      slashHint: true,
    })
    expect(base).toEqual({ tailMax: 0, viewportH: 26 })
    expect(withHint).toEqual({ tailMax: 0, viewportH: 25 })
  })

  it('slashHintFrameLines 恒等式', () => {
    expect(slashHintFrameLines(true)).toBe(1)
    expect(slashHintFrameLines(false)).toBe(0)
  })

  it('总高恒等式含 slashHint（与 toolActive/审批/hint 全开组合）', () => {
    const opts = {
      hintLines: 1,
      toolActive: true,
      hitlLines: 7,
      streaming: true,
      pinnedLines: 0,
      hubOpen: false,
      slashHint: true,
    }
    const b = frameLayout(50, opts)
    const fixedOverlay = (opts.toolActive ? 1 : 0) + (opts.slashHint ? 1 : 0) + opts.hitlLines
    const total = TOPBAR_LINES + b.viewportH + b.tailMax + fixedOverlay + 1 + 1 + opts.hintLines
    expect(total).toBe(50)
    // 流式赢家：尾巴吃满 available（36），视口归零
    expect(b).toEqual({ tailMax: 36, viewportH: 0 })
  })
})

describe('buildRuler（右侧标尺 minimap：翻页出屏的交换仍标记可见）', () => {
  it('内容不超视口：标记 1:1 落在交换行，无窗位指示', () => {
    const rows = buildRuler({
      height: 10,
      total: 8,
      top: 0,
      exchanges: [{ line: 0 }, { line: 4 }],
    })
    expect(rows).toHaveLength(10)
    expect(rows[0]).toBe(' --')
    expect(rows[4]).toBe(' --')
    expect(rows[1]).toBe('   ')
  })

  it('可滚动：按比例压缩；窗位指示 │；实况交换 ==', () => {
    const rows = buildRuler({
      height: 10,
      total: 100,
      top: 90,
      exchanges: [{ line: 0, live: true }, { line: 50 }],
    })
    expect(rows[0]).toBe(' ==')
    expect(rows[5]).toBe(' --')
    expect(rows[9]).toBe('│  ')
  })
})

describe('hitlFrameLines（边框 2 + 标题 1 + 来源/命令/规则 0/1 + prompt + 提示 1）', () => {
  it('单行 prompt 无卡片行：5 行（2 边框 + 3 内容）', () => {
    expect(hitlFrameLines(1, { source: false, command: false, rule: false })).toBe(5)
  })

  it('有命令或折行 prompt 按实际行数加', () => {
    expect(hitlFrameLines(1, { source: false, command: true, rule: false })).toBe(6)
    expect(hitlFrameLines(3, { source: false, command: true, rule: false })).toBe(8)
    // 空折行按 1 行兜底
    expect(hitlFrameLines(0, { source: false, command: false, rule: false })).toBe(5)
  })

  it('P3 新增：shell 审批含来源行 + command + 命中规则行（帧恒等式随行数同步）', () => {
    // 完整 shell 卡：2 + 1 + 1(来源) + 1(命令) + 1(规则) + prompt + 1
    expect(hitlFrameLines(1, { source: true, command: true, rule: true })).toBe(8)
    // command 未通过 shell 字段（无 shell 但来源/规则也不会有——公式自洽）
    expect(hitlFrameLines(1, { source: true, command: false, rule: false })).toBe(6)
    expect(hitlFrameLines(2, { source: true, command: true, rule: false })).toBe(8)
  })
})
