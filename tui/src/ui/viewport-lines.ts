// 视口行管线（纯逻辑，可测）：Block → segment 行 → 列宽 wrap → 视口切片。
// 全屏 alt-screen 形态的唯一渲染源：块样式在此降维为数据（Line = Segment[]），
// 颜色由 Ink <Text> 渲染，不经 chalk/ANSI 透传；行数由我们自算，保证满屏帧高恒定。
import stringWidth from 'string-width'
import { toolDisplayOutput, type Block, type ToolBlock, type UserBlock } from '../state/blocks.js'
import { COLOR, formatMs, SYMBOL } from '../theme.js'

/** 最小可折行宽度（更窄按此硬拆，防死循环） */
const MIN_WRAP_WIDTH = 2

export interface Segment {
  text: string
  color?: string
  dim?: boolean
  bold?: boolean
  inverse?: boolean
  /** 背景填充（用户消息隔离区等） */
  bg?: string
}
export type Line = Segment[]

const STATUS_LABEL = { running: 'running', ok: 'done', error: 'error' } as const
const STATUS_COLOR = { running: COLOR.warn, ok: COLOR.ok, error: COLOR.err } as const

/** 行宽（列） */
export function lineWidth(line: Line): number {
  return line.reduce((n, s) => n + stringWidth(s.text), 0)
}

/** 工具块 → segment 行（bullet 状态色 + 工具名 + summary + 折叠输出） */
function toolSegments(block: ToolBlock): Line[] {
  const lines: Line[] = []
  const header: Line = [
    { text: `${SYMBOL.bullet} `, color: STATUS_COLOR[block.status] },
    { text: block.tool, color: COLOR.tool, bold: true },
  ]
  if (block.summary) header.push({ text: ` ${block.summary}`, dim: true })
  header.push({
    text: `  ${STATUS_LABEL[block.status]}${block.elapsedMs != null ? ` · ${formatMs(block.elapsedMs)}` : ''}`,
    dim: true,
  })
  lines.push(header)
  if (block.description) {
    lines.push([{ text: `  ${SYMBOL.branch} ${block.description}`, dim: true }])
  }
  const output = toolDisplayOutput(block, block.expanded)
  if (output) {
    for (const text of output.split('\n')) {
      const isErr = block.status === 'error'
      const seg: Segment = { text: `  ${SYMBOL.branch} ${text}`, dim: !isErr }
      if (isErr) seg.color = COLOR.err
      lines.push([seg])
    }
  }
  return lines
}

/**
 * 块 → segment 行（样式唯一来源；连续同风格 segment 不合并，wrap 后统一合并）。
 * 用户消息（用户设定）：前后各一道全宽分页线，中间区域涂底色隔离——与输入行视觉彻底区分；
 * 分页线宽度随终端列，故需 columns。
 */
export function blockToSegments(block: Block, columns: number): Line[] {
  switch (block.kind) {
    case 'user': {
      const rule: Line = [
        { text: SYMBOL.hline.repeat(Math.max(columns, 2)), dim: true, color: COLOR.ghostFaint },
      ]
      const body: Line = [
        { text: `${SYMBOL.user} `, color: COLOR.accent, bg: COLOR.userBg },
        { text: block.text || ' ', bg: COLOR.userBg },
      ]
      return [rule, body, rule]
    }
    case 'agent':
      return [[{ text: block.text }]]
    case 'thinking':
      return [[{ text: `✻ ${block.text}`, color: COLOR.thinking, dim: true }]]
    case 'tool':
      return toolSegments(block)
    case 'hitl': {
      const line: Line = [
        { text: `⚑ ${block.hitlKind}: ${block.prompt.split('\n')[0]}`, dim: true },
      ]
      if (block.answer) line.push({ text: ` (answer: ${block.answer})` })
      return [line]
    }
    case 'system':
      return block.level === 'error'
        ? [[{ text: `✗ ${block.text}`, color: COLOR.err }]]
        : [[{ text: `· ${block.text}`, dim: true }]]
  }
}

// — wrap ---------------------------------------------------------------------

/** 断行单元：CJK 宽字符自成断点，拉丁聚词，空格独立 */
interface WrapUnit {
  text: string
  seg: Segment
}

function tokenizeLine(line: Line): WrapUnit[] {
  const units: WrapUnit[] = []
  for (const seg of line) {
    if (!seg.text) continue
    const chars = seg.text.match(/./gu) ?? []
    let word = ''
    const flushWord = (): void => {
      if (word) {
        units.push({ text: word, seg })
        word = ''
      }
    }
    for (const ch of chars) {
      if (ch === ' ' || ch === '\t') {
        flushWord()
        units.push({ text: ch, seg })
        continue
      }
      if (stringWidth(ch) > 1) {
        // CJK/emoji 宽字符：可任意断点
        flushWord()
        units.push({ text: ch, seg })
        continue
      }
      word += ch
    }
    flushWord()
  }
  return units
}

/** 合并相邻同风格 segment（wrap 产生的碎片收敛，减少 Ink 节点数） */
function coalesce(line: Line): Line {
  const out: Line = []
  for (const s of line) {
    const last = out[out.length - 1]
    if (
      last &&
      last.color === s.color &&
      last.dim === s.dim &&
      last.bold === s.bold &&
      last.inverse === s.inverse &&
      last.bg === s.bg
    ) {
      last.text += s.text
    } else {
      out.push({ ...s })
    }
  }
  return out
}

/**
 * segment 行 → 按列宽折行（CJK 宽字符感知）。
 * 规则：贪心装行；行断在空格/CJK 边界；超宽无空格词按字符硬拆；
 * 折行处行尾空格丢弃、新行行首空格不带。空行保留为空行。
 */
export function wrapLines(lines: Line[], width: number): Line[] {
  const w = Math.max(MIN_WRAP_WIDTH, width)
  const out: Line[] = []
  for (const line of lines) {
    if (lineWidth(line) === 0) {
      out.push([])
      continue
    }
    // 单元超宽（长 URL / base64）：按字符硬拆
    const units: WrapUnit[] = []
    for (const u of tokenizeLine(line)) {
      if (stringWidth(u.text) <= w) {
        units.push(u)
        continue
      }
      const chars = u.text.match(/./gu) ?? []
      let chunk = ''
      for (const ch of chars) {
        if (stringWidth(chunk + ch) > w) {
          units.push({ text: chunk, seg: u.seg })
          chunk = ch
        } else {
          chunk += ch
        }
      }
      if (chunk) units.push({ text: chunk, seg: u.seg })
    }
    let cur: Line = []
    let curW = 0
    const flush = (): void => {
      // 丢行尾空格单元
      while (cur.length) {
        const last = cur[cur.length - 1]
        if (last && last.text.trim()) break
        cur.pop()
      }
      if (cur.length) out.push(coalesce(cur))
      else out.push([])
      cur = []
      curW = 0
    }
    for (const u of units) {
      const uw = stringWidth(u.text)
      if (curW + uw > w && cur.length > 0) {
        flush()
        if (!u.text.trim()) continue
      }
      cur.push({ ...u.seg, text: u.text })
      curW += uw
    }
    flush()
  }
  return out
}

/** 纯文本（含 \n）→ 折行 segment（钉固区流式尾巴等使用） */
export function wrapPlainText(text: string, width: number): Line[] {
  return wrapLines(
    text.split('\n').map((l) => (l ? [{ text: l }] : [])),
    width,
  )
}

/** 行首截断（保头，超宽加 …；状态栏等单行元素防换行破坏帧高） */
export function clipLine(line: Line, width: number): Line {
  const w = Math.max(1, width)
  if (lineWidth(line) <= w) return line
  const first = wrapLines([line], w - 1)[0] ?? []
  const tail = first[first.length - 1]
  return [...first, { text: '…', dim: tail?.dim }]
}

/** 行尾截断（保尾 + 行首 …；append-only 输入行：光标恒在末尾，尾截断即正确视口） */
export function clipLineTail(line: Line, width: number): Line {
  const w = Math.max(1, width)
  if (lineWidth(line) <= w) return line
  const kept: Line = []
  let used = 1 // 行首 … 占 1 列
  for (let i = line.length - 1; i >= 0; i -= 1) {
    const seg = line[i]
    if (!seg) break
    const segW = stringWidth(seg.text)
    if (used + segW <= w) {
      kept.unshift({ ...seg })
      used += segW
      continue
    }
    const keep = w - used
    if (keep > 0) {
      // 从尾部向前聚合字符直到占满 keep 列
      const chars = seg.text.match(/./gu) ?? []
      let tail = ''
      for (let j = chars.length - 1; j >= 0; j -= 1) {
        const ch = chars[j]
        if (stringWidth(ch + tail) > keep) break
        tail = ch + tail
      }
      if (tail) kept.unshift({ ...seg, text: tail })
    }
    break
  }
  return [{ text: '…' }, ...kept]
}

// — 视口切片 -------------------------------------------------------------------

/**
 * 视口窗口：取距底部 offset 行之上的 height 行（offset 0 = 跟随最新）。
 * offset 钳制在 [0, max(0, total-height)]；内容不足 height 时**底部补空行**
 *（用户设定：折叠存根自顶部对齐向下展开——新交换在下方追加、旧存根向上翻页；
 * 视口顶下方留白，输入区仍钉底部）。
 */
export function sliceViewport(lines: Line[], offset: number, height: number): Line[] {
  const total = lines.length
  const maxOffset = Math.max(0, total - height)
  const off = Math.max(0, Math.min(offset, maxOffset))
  const bottom = total - off
  const start = Math.max(0, bottom - height)
  const visible = lines.slice(start, Math.max(start, bottom))
  const pad = Math.max(0, height - visible.length)
  return [...visible, ...Array.from({ length: pad }, () => [])]
}

/**
 * 置顶窗口：自 start 行向下取 height 行，不足垫底（置顶消息钉在视口顶，内容向下展开）。
 * run 进行中问题块置顶（用户设定：发送后置顶、完成后折叠回常规流）时使用。
 */
export function sliceWindowTop(lines: Line[], start: number, height: number): Line[] {
  const from = Math.max(0, Math.min(start, lines.length))
  const visible = lines.slice(from, Math.min(lines.length, from + Math.max(0, height)))
  const pad = Math.max(0, height - visible.length)
  return [...visible, ...Array.from({ length: pad }, () => [])]
}

// — 块列表 → 视口行（缓存） -------------------------------------------------------

/** 缓存上限：会话块数远低于此，超出即整体重建（简单可靠） */
const CACHE_MAX = 600

const cache = new Map<string, Line[]>()

/**
 * 指纹必须覆盖块的原地突变（releaseOldOutputs 原位置空 output、expand 换对象同 id）：
 * 含 columns / expanded / outputReleased / output 长度，内容变化即失效。
 */
function fingerprint(b: Block, columns: number): string {
  const base = `${b.id}:${columns}`
  return b.kind === 'tool'
    ? `${base}:${b.expanded ? 1 : 0}:${b.outputReleased ? 1 : 0}:${b.output?.length ?? 0}`
    : base
}

/** 连续工具块之间的全宽分割线（用户设定；宽度随终端列） */
function separatorLine(columns: number): Line {
  return [{ text: SYMBOL.hline.repeat(Math.max(columns, 24)), dim: true }]
}

/**
 * 交换视图状态（用户设定：发送后置顶、完成后折叠、展开懒加载）：
 * - `-1` 实况全量（run 进行中：问题带 + 全部成员，置顶窗口自切片）
 * - `0` 折叠存根（问题行 + 摘要行，两行）
 * - `>0` 展开：自尾部物化 N 行，超出部分以 ⋯ 标记行示出（上滚分块加载）
 */
export type ExchangeView = Record<string, number>

/** 单个交换在视口行数组中的物化区间 */
export interface ExchangeRange {
  /** 物化区域 [start, end) */
  start: number
  end: number
  /** 未物化行数（折叠/截断之外的隐藏量；0 = 已全量） */
  hidden: number
}

export interface ViewportBuild {
  lines: Line[]
  /** headId → 物化区间（随折叠/加载动态变化） */
  ranges: Map<string, ExchangeRange>
}

/** 块（含前置分割线）物化为行 */
function pushMemberLines(out: Line[], b: Block, columns: number): void {
  if (b.separatorBefore) out.push(separatorLine(columns))
  out.push(...wrapBlock(b, columns))
}

/** 折叠存根问题行：底色带单行（分页线省略，保持紧凑） */
function collapsedQuestionLine(head: UserBlock, columns: number): Line {
  const text = head.text.split('\n')[0] || '(empty)'
  return clipLine(
    [
      { text: `${SYMBOL.user} `, color: COLOR.accent, bg: COLOR.userBg },
      { text, bg: COLOR.userBg },
    ],
    columns,
  )
}

/** 交换统计：总折行数 + 工具调用数（摘要行用；折行走缓存，只算一次） */
function exchangeStats(members: Block[], columns: number): { total: number; tools: number } {
  let total = 0
  let tools = 0
  for (const m of members) {
    total += wrapBlock(m, columns).length
    if (m.kind === 'tool') tools += 1
  }
  return { total, tools }
}

/**
 * 已完成块列表 → 视口行（按交换三态物化）：
 * user 块开启一个交换（其后所有块归入）；首 user 之前的系统块直接渲染。
 * 折叠存根 2 行（有总结展示总结，无总结回退行数统计）；实况全量；
 * 展开态自尾部物化 N 行，截断处以 ⋯ 标记行示出隐藏量。
 */
export function buildViewportLines(
  blocks: Block[],
  columns: number,
  view: ExchangeView,
  summaries: Record<string, string> = {},
): ViewportBuild {
  if (cache.size > CACHE_MAX) cache.clear()
  const lines: Line[] = []
  const ranges = new Map<string, ExchangeRange>()

  let i = 0
  while (i < blocks.length) {
    const b = blocks[i]
    if (!b) break
    if (b.kind !== 'user') {
      pushMemberLines(lines, b, columns)
      i += 1
      continue
    }
    // 收集交换成员：head（user）+ 其后直到下一个 user
    const head = b
    const members: Block[] = [head]
    i += 1
    while (i < blocks.length && blocks[i]?.kind !== 'user') {
      const m = blocks[i]
      if (m) members.push(m)
      i += 1
    }
    appendExchange(lines, ranges, head, members, columns, view[head.id] ?? 0, summaries[head.id])
  }
  return { lines, ranges }
}

function appendExchange(
  lines: Line[],
  ranges: Map<string, ExchangeRange>,
  head: UserBlock,
  members: Block[],
  columns: number,
  loaded: number,
  summary?: string,
): void {
  const start = lines.length
  if (loaded === 0) {
    // 折叠存根：问题行 + 摘要行（有总结展示总结，否则回退行数统计）
    const { total, tools } = exchangeStats(members, columns)
    const detail = summary
      ? `  ${SYMBOL.elide} ${summary} · Ctrl+E expand`
      : `  ${SYMBOL.elide} ${total} lines · ${tools} tool${tools === 1 ? '' : 's'} · Ctrl+E expand`
    lines.push(collapsedQuestionLine(head, columns))
    lines.push(clipLine([{ text: detail, dim: true }], Math.max(2, columns)))
    ranges.set(head.id, { start, end: lines.length, hidden: total })
    return
  }
  if (loaded === -1) {
    // 实况全量：问题带 + 全部成员（置顶窗口自切片，物化即缓存引用，代价可控）
    for (const m of members) pushMemberLines(lines, m, columns)
    ranges.set(head.id, { start, end: lines.length, hidden: 0 })
    return
  }
  // 展开：自尾部物化 loaded 行（分割线随所属块搭载，不计入预算）
  const stack: Line[][] = []
  let acc = 0
  let truncated = false
  for (let j = members.length - 1; j >= 0; j -= 1) {
    const m = members[j]
    if (!m) break
    const w = wrapBlock(m, columns)
    if (acc + w.length <= loaded) {
      const whole: Line[] = []
      pushMemberLines(whole, m, columns)
      stack.unshift(whole)
      acc += w.length
      continue
    }
    const take = Math.max(0, loaded - acc)
    if (take > 0) stack.unshift(w.slice(-take))
    acc += take
    truncated = true
    break
  }
  const { total } = exchangeStats(members, columns)
  if (truncated) {
    stack.unshift([
      [
        {
          text: `  ${SYMBOL.elide} +${total - acc} lines (scroll up to load · Ctrl+E collapse)`,
          dim: true,
        },
      ],
    ])
  }
  for (const part of stack) lines.push(...part)
  ranges.set(head.id, { start, end: lines.length, hidden: truncated ? total - acc : 0 })
}

/** 单块折行行数（置顶帧预算用；走同一缓存） */
export function blockLineCount(block: Block, columns: number): number {
  return wrapBlock(block, columns).length
}

/** 单块折行（缓存命中或重算） */
function wrapBlock(b: Block, columns: number): Line[] {
  const key = fingerprint(b, columns)
  let wrapped = cache.get(key)
  if (!wrapped) {
    wrapped = wrapLines(blockToSegments(b, columns), columns)
    cache.set(key, wrapped)
  }
  return wrapped
}

/** 测试辅助：清空折行缓存 */
export function resetViewportCacheForTest(): void {
  cache.clear()
}
