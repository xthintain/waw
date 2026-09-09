// 终端布局数学（纯逻辑，可测）：宽度断点（chrome 渐进显隐）+ 满屏帧高度预算。
// 全屏 alt-screen 形态：顶栏 + 视口 + 钉固区 总高恒等于 rows（Ink 满屏帧路径）；
// resize（SIGWINCH → useWindowSize）→ 预算与折行全量重排。

/** 顶栏分段断点（列宽 → 哪些段可见）：全部隐掉后仍保留词标 + 分支 */
export function chromeBreakpoint(columns: number): {
  subtitle: boolean
  ahead: boolean
  ctx: boolean
} {
  return {
    subtitle: columns >= 64,
    ahead: columns >= 78,
    ctx: columns >= 56,
  }
}

/** 顶栏行数：词标行 + 规则线 */
export const TOPBAR_LINES = 2

/** 流式尾巴（钉固区文本）最大行数 */
export const STREAM_TAIL_MAX = 50

export interface FrameBudget {
  /** 流式尾巴可用行数（0 = 无流式内容） */
  tailMax: number
  /** 视口行数（历史窗口高度；流式时让位于尾巴） */
  viewportH: number
}

/**
 * 帧预算：`2(顶栏) + viewportH + tail + tool + hitl + 1(输入) + 1(状态) + hint == rows`。
 * 置顶期（run 进行中问题块钉视口顶）：视口保底容纳置顶块（pinnedLines），尾巴让位——
 * 回答流在问题下方展开。行数不恰好满屏时 Ink 退回底锚渲染（满屏判定 `>=`），
 * 只影响钉框精度不破坏输出。
 */
export function frameLayout(
  rows: number,
  opts: {
    hintLines: number
    toolActive: boolean
    hitlLines: number
    streaming: boolean
    /** 置顶块折行行数（0 = 无置顶） */
    pinnedLines: number
    /** 库存面板打开：流式尾巴强制让位（streaming 参数忽略等价），视口吃满 */
    hubOpen: boolean
    /** 斜杠候选层（/ 输入中）：钉固 1 行，与 toolActive 同列（默认 false） */
    slashHint?: boolean
  },
): FrameBudget {
  const fixed = TOPBAR_LINES + 1 + 1 + opts.hintLines
  const overlay = (opts.toolActive ? 1 : 0) + (opts.slashHint ? 1 : 0) + opts.hitlLines
  const available = Math.max(0, rows - fixed - overlay)
  // 置顶块至少完整可见（极小屏按 available 截断）
  const reserved = opts.pinnedLines > 0 ? Math.min(opts.pinnedLines, available) : 0
  const tailMax = opts.hubOpen
    ? 0
    : opts.streaming
      ? Math.max(0, Math.min(STREAM_TAIL_MAX, available - reserved))
      : 0
  return { tailMax, viewportH: Math.max(0, available - tailMax) }
}

/** slash 候选层行数恒等式（钉固 1 行；frameLayout 与渲染同源） */
export function slashHintFrameLines(hasHint: boolean): number {
  return hasHint ? 1 : 0
}

/**
 * HITL 弹层行数：边框 2 + 标题 1 + 来源行(shell_approval 1) + (命令 1) +
 * (命中规则行 1) + 预折行 prompt + 键位提示 1——与 hitlCardLines 层次严格同源（帧恒等式）。
 */
export function hitlFrameLines(
  promptLines: number,
  card: { source: boolean; command: boolean; rule: boolean },
): number {
  return (
    2 +
    1 +
    (card.source ? 1 : 0) +
    (card.command ? 1 : 0) +
    (card.rule ? 1 : 0) +
    Math.max(1, promptLines) +
    1
  )
}

// — 右侧标尺（minimap） ——————————————————————————————————————————————

/** 视口右侧标尺宽度（列）：1 列视口窗位指示 + 2 列交换标记 */
export const RULER_WIDTH = 3

export interface RulerExchange {
  /** 交换 head（存根问题行）的绝对行号 */
  line: number
  /** 实况（run 进行中）交换 */
  live?: boolean
}

/**
 * 视口右侧标尺（用户设定）：旧交换翻页出屏后仍以标记可见——
 * 每段完成的交换一行 `--`（总结过的对话），实况交换 `==`；
 * 行按总行数比例压缩（minimap）。可滚动时（total > height）以 `│`
 * 示出当前视口窗位，滚动回看时用于定位。每行恰 RULER_WIDTH 列。
 */
export function buildRuler(opts: {
  height: number
  total: number
  top: number
  exchanges: RulerExchange[]
}): string[] {
  const h = Math.max(1, opts.height)
  const total = Math.max(1, opts.total)
  const win = Array.from({ length: h }, () => ' ')
  const mark = Array.from({ length: h }, () => '  ')
  // 内容不满屏：1:1 对齐（标记贴近存根行）；超屏：按比例压缩（minimap）
  const compress = (line: number): number =>
    total <= h
      ? Math.min(h - 1, Math.max(0, line))
      : Math.min(h - 1, Math.max(0, Math.floor((line * h) / total)))
  for (const ex of opts.exchanges) {
    const r = compress(ex.line)
    mark[r] = ex.live ? '==' : '--'
  }
  if (opts.total > h) {
    const wTop = compress(opts.top)
    const wBot = compress(Math.min(opts.total - 1, opts.top + h - 1))
    for (let r = wTop; r <= wBot; r += 1) win[r] = '│'
  }
  return win.map((w, r) => w + (mark[r] ?? '  '))
}
