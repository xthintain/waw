import { clipCardRows, toolCardRows } from './tool-view.js'
import { gradientText } from './gradient.js'
import {
  thinkChars,
  thinkCtxDefault,
  thinkModeFor,
  thinkTotalLines,
  thinkWindow,
  breatheColor,
  shimmerColor,
  type RailMark,
  type ThinkCtx,
} from './think-model.js'
export { thinkCtxDefault } from './think-model.js'
export type { ThinkCtx } from './think-model.js'
// Rendering helpers that used to live here. Kept on the module's public surface
// so callers (and tests) keep one import path for the stream's pieces.
export { gradientColor, gradientText, lerpColor } from './gradient.js'
import type { ReactNode } from 'react'
import { Box, Text } from 'ink'
import { theme } from '../theme.js'
import { normalizeMarkdown } from '../lib/normalize-markdown.js'
import { bodyText } from './body-text.js'
import { annotate, clipLines, lineWidthText } from './annotate.js'
import { toneColor } from './tone.js'
import { STREAM_LEADING, type Leading } from './leading.js'
import { airBefore } from './rhythm.js'

export { normalizeMarkdown }
import { toolDrawLines } from './tool-row.js'
import { fmtCount, fmtMs } from '../lib/format.js'
import { lineRows } from '../lib/ea-width.js'
import type { StreamBlock } from '../ui-state/model.js'

/**
 * Text width available to one annotated body line (undefined ⇒ unknown).
 *
 * ONE expression for both consumers: the renderer folds/splits against it and
 * the row budget measures against it. Two slightly different widths is exactly
 * how a line under-counts one row and the stream overflows its box. The floor
 * keeps a divider sane on a very narrow terminal; it is part of the shared
 * value, so it cannot shift one side without the other.
 */
function bodyTextWidth(columns?: number): number | undefined {
  return columns === undefined ? undefined : Math.max(8, columns - BODY_CHROME_COLS)
}

const RAIL = '┃'

/** Last block of `kind` in this (already sliced) list, or -1. */
function lastIndexOfKind(blocks: StreamBlock[], kind: StreamBlock['kind']): number {
  for (let i = blocks.length - 1; i >= 0; i--) if (blocks[i]!.kind === kind) return i
  return -1
}
/** Width of a rail prefix, used to indent the lines after the first. */
const RAIL_INDENT = '  '

/**
 * Keep the rows of a block inside the window's cut, the way `clipLines` does for
 * annotated bodies.
 *
 * `clipTop`/`clipBottom` are LOGICAL-line counts, which is exactly what
 * `blockRowHeights` produces one entry per — so slicing by index cannot drift
 * from what the budget charged. Before this, only the text and thinking branches
 * honoured the clip at all: a user message, a turn rail, a tool card or a system
 * line sitting at the window's edge was drawn whole no matter what the cut said,
 * and the band overflowed its box (the extra rows printed on the frame's bottom
 * border, and the terminal kept whatever had been drawn there before).
 */
function sliceRows(rows: ReactNode[], clipTop: number, clipBottom: number): ReactNode[] {
  if (clipTop <= 0 && clipBottom <= 0) return rows
  const end = Math.max(clipTop, rows.length - Math.max(0, clipBottom))
  return rows.slice(clipTop, end)
}

/** Per-block turn-frame info computed by one scan in `Stream`. */
function ThinkBlock({
  b,
  index,
  ctx,
  phase,
  mark,
  clipTop = 0,
  clipBottom = 0,
  hot = false,
}: {
  b: Extract<StreamBlock, { kind: 'thinking' }>
  index: number
  ctx: ThinkCtx
  phase: number
  mark: RailMark
  clipTop?: number
  clipBottom?: number
  /** `ctrl+e` targets this segment (the last one the band draws). */
  hot?: boolean
}) {
  const railColor = mark.active ? theme.accent : theme.line2
  const mode = thinkModeFor(index, b, ctx)
  const total = thinkTotalLines(b)
  const chars = thinkChars(b)
  const rail = <Text color={railColor}>{RAIL} </Text>

  if (mode === 'collapsed') {
    // One row: either it is inside the window or it is not. The window branch
    // below slices its rows; this one used to ignore the cut, so a collapsed
    // segment at the window's edge drew a row the budget had already dropped.
    if (clipTop > 0 || clipBottom > 0) return null
    const meta = [b.ms !== undefined ? fmtMs(b.ms) : undefined, `${fmtCount(chars)} chars`]
      .filter(Boolean)
      .join(' · ')
    return (
      <Text>
        {rail}
        <Text color={theme.dim}>{'┊ '}</Text>
        <Text color={theme.dim}>{`thought · ${meta}`}</Text>
        {total > 1 ? (
          <Text color={theme.dim}>{hot ? '   ctrl+e or click' : '   click'}</Text>
        ) : null}
      </Text>
    )
  }

  const animLines = ctx.anim?.index === index ? ctx.anim.lines : undefined
  const animKind = ctx.anim?.index === index ? ctx.anim.kind : undefined
  const cap = ctx.focusIndex === index && ctx.anim?.index !== index ? ctx.expandCap : ctx.streamCap
  const w = thinkWindow(b.text, cap, ctx.offset, ctx.follow, animLines)
  const flowing = ctx.running && b.ms === undefined
  const headColor = flowing ? breatheColor(phase) : theme.think
  // While a segment is folding away it is still "thinking"; only a user-opened
  // window (or a finished reveal) reads as `expanded`.
  const label = flowing || animKind === 'collapse' ? 'thinking' : 'expanded'
  const meta = [
    !flowing && b.ms !== undefined ? fmtMs(b.ms) : undefined,
    `${fmtCount(chars)} chars`,
    flowing
      ? ctx.follow
        ? 'tail'
        : 'paused'
      : `lines ${w.above + 1}–${w.above + w.lines.length} / ${total}`,
  ]
    .filter(Boolean)
    .join(' · ')
  const more = ctx.focusIndex === index && !ctx.follow ? ' · pgdn for more' : ''

  // Rows are a list so the viewport clip can drop whole rows at either edge —
  // a thinking window is never clipped mid-body by fitStream's text slicing.
  // Each row is ONE <Text> with nested spans (see the text branch: sibling
  // <Text>s in a Box shrink and chop when a long line runs out of room).
  const rows: ReactNode[] = [
    <Text key="head">
      {rail}
      <Text color={headColor}>{'┊ '}</Text>
      <Text color={headColor} bold>
        {label}
      </Text>
      <Text color={theme.dim}>{` · ${meta}`}</Text>
    </Text>,
  ]
  if (w.above > 0)
    rows.push(
      <Text key="above">
        {rail}
        <Text color={theme.dim}>{`  ⋮ ${fmtCount(w.above)} lines above`}</Text>
      </Text>,
    )
  w.lines.forEach((line, i) =>
    rows.push(
      <Text key={`l${i}`}>
        {rail}
        <Text color={flowing ? shimmerColor(i, phase) : theme.thinkText}>{`   ${line}`}</Text>
      </Text>,
    ),
  )
  if (w.below > 0)
    rows.push(
      <Text key="below">
        {rail}
        <Text color={theme.dim}>{`  ⋮ ${fmtCount(w.below)} lines below${more}`}</Text>
      </Text>,
    )

  const end = Math.max(clipTop, rows.length - clipBottom)
  return <Box flexDirection="column">{rows.slice(clipTop, end)}</Box>
}

/** Line, corner-to-corner: `── agent ──────` opens, `──── done · 2.1s ──` closes. */
function TurnLine({
  side,
  label,
  stats,
  gradient = false,
  ellipsis = false,
  phase = 0,
  tone = 'accent',
  active,
}: {
  side: 'open' | 'close'
  label: string
  stats?: string
  /** Roll the label gradient (open while animating / live `working` close). */
  gradient?: boolean
  /** Append the dim `…` (live close only). */
  ellipsis?: boolean
  phase?: number
  /** The label's colour: the accent for a normal turn, the error tone for a failed one. */
  tone?: 'accent' | 'err'
  active: boolean
}) {
  return (
    // ONE <Text>, nested spans, and `truncate`: this is a decorated rule that
    // must stay exactly one row, so it degrades by cutting its tail rather than
    // wrapping (a wrapped frame rule would eat a row the budget never reserved).
    // Sibling <Text>s in a <Box> would instead shrink and chop the label.
    <Text wrap="truncate">
      <Text color={active ? theme.accent : theme.line2}>{RAIL} </Text>
      <Text color={theme.line2}>{'─'.repeat(side === 'open' ? 2 : 8)} </Text>
      {gradient ? (
        <Text color={tone === 'err' ? theme.err : theme.accent} bold>
          {tone === 'err' ? label : gradientText(label, phase)}
          {ellipsis ? <Text color={theme.dim}> …</Text> : null}
        </Text>
      ) : (
        <Text
          color={side === 'open' ? theme.accent : label === 'failed' ? theme.err : theme.dim}
          bold
        >
          {label}
        </Text>
      )}
      {stats ? <Text color={theme.dim}>{stats}</Text> : null}
      <Text color={theme.line2}> {'─'.repeat(side === 'open' ? 24 : 2)}</Text>
    </Text>
  )
}

function Line({
  b,
  index,
  clipTop = 0,
  clipBottom = 0,
  phase = 0,
  animateOpen = false,
  hot = false,
  mark = { rail: false, active: false },
  think = thinkCtxDefault,
  columns,
}: {
  b: StreamBlock
  index: number
  clipTop?: number
  clipBottom?: number
  /** This block is what `ctrl+o` / `ctrl+e` would act on right now. */
  hot?: boolean
  phase?: number
  animateOpen?: boolean
  mark?: RailMark
  think?: ThinkCtx
  /** Body width for width-aware structure (divider length). */
  columns?: number
}) {
  switch (b.kind) {
    case 'user': {
      // Your own message sits on the RIGHT, like the echo of what you typed.
      // Each source line is right-aligned separately (a multi-line paste stays a
      // block). The air above it is NOT drawn here: it is a property of the turn
      // break, computed once from the full block list (`rhythm.ts`) and charged
      // to the budget, so a sliced window cannot lose it.
      //
      // The row width is EXPLICIT: `width="100%"` resolves against a chain of
      // non-stretching boxes (Ink defaults to align-items: flex-start), so the
      // percentage buys nothing and the row would stay left-aligned.
      const rows: ReactNode[] = b.text.split('\n').map((line, i) => (
        <Box
          key={`u${i}`}
          width={columns === undefined ? undefined : Math.max(8, columns - BARE_CHROME_COLS)}
          justifyContent="flex-end"
        >
          <Text bold color={theme.ink}>
            <Text color={theme.accent}>❯ </Text>
            <Text backgroundColor={theme.userband}>{' ' + line + ' '}</Text>
          </Text>
        </Box>
      ))
      if (b.attachments?.length) {
        rows.push(
          <Box
            key="att"
            width={columns === undefined ? undefined : Math.max(8, columns - BARE_CHROME_COLS)}
            justifyContent="flex-end"
          >
            <Text color={theme.dim}>
              {'→ '}
              {b.attachments.map((a) => a.name).join(', ')}
            </Text>
          </Box>,
        )
      }
      const kept = sliceRows(rows, clipTop, clipBottom)
      if (!kept.length) return null
      return <Box flexDirection="column">{kept}</Box>
    }
    case 'open':
      if (clipTop > 0 || clipBottom > 0) return null
      return (
        <TurnLine
          side="open"
          label={b.label}
          phase={phase}
          gradient={animateOpen}
          active={mark.active}
        />
      )
    case 'thinking':
      // The cut has to travel WITH the block: `ThinkBlock` slices its rows for the
      // streaming/expanded window, and a collapsed segment is one row that either
      // fits or does not. It used to receive neither number, so a segment at the
      // window's edge always drew — one row the budget had already dropped.
      return (
        <ThinkBlock
          b={b}
          index={index}
          ctx={think}
          phase={phase}
          mark={mark}
          clipTop={clipTop}
          clipBottom={clipBottom}
          hot={hot}
        />
      )
    case 'text': {
      // Annotated, not flattened: the same `annotate()` the row budget uses, so
      // what is drawn and what was reserved can never diverge. Line 0 keeps the
      // turn rail; the rest indent to match (the budget charges every line for
      // the rail, so indenting keeps the drawing inside its reservation).
      const body = clipLines(
        annotate(bodyText(b.text), bodyTextWidth(columns)),
        clipTop,
        clipBottom,
      )
      if (!body.length) return null
      return (
        <Box flexDirection="column">
          {body.map((l, i) => {
            const blank = !lineWidthText(l).trim()
            // ONE <Text> per row, everything else NESTED inside it.
            //
            // A `<Box>` lays its children out as flex items, so one <Text> per
            // segment makes the segments shrinkable boxes: the moment their
            // total width passes the row, Yoga shrinks each one and Ink paints
            // it at its shrunken width — the words come out chopped and spread
            // across the line (`.cla .co .cur …`). Nesting instead flows the
            // whole run as TEXT, so a long paragraph wraps like a paragraph.
            //
            // The lead is a plain string, never a Box: an empty `<Text>{''}</Text>`
            // measures zero height and would collapse a blank row the budget
            // already reserved (every row below would shift up).
            const lead = mark.rail ? RAIL_INDENT : blank ? ' ' : ''
            return (
              <Text key={i}>
                {i === 0 && mark.rail ? <RailPrefix mark={mark} /> : lead}
                {l.prefix ? <Text color={toneColor(l.prefixTone)}>{l.prefix}</Text> : null}
                {l.segs.map((s, j) => (
                  <Text
                    key={j}
                    color={toneColor(s.tone)}
                    bold={s.tone === 'heading'}
                    backgroundColor={s.tone === 'hl' ? theme.accent : undefined}
                  >
                    {s.text}
                  </Text>
                ))}
              </Text>
            )
          })}
        </Box>
      )
    }
    case 'tool': {
      // The rail must live INSIDE the card's clip decision: a card clipped to
      // nothing still renders one row if a prefix box sits beside it, and that
      // row is one the budget already dropped.
      const kept = clipCardRows(toolCardRows(b, hot), clipTop, clipBottom)
      if (!kept.length) return null
      return (
        <Box>
          {/* The rail is a fixed-width marker: pin it so a long tool name can
              never shrink it into a chopped glyph. */}
          <Box flexShrink={0}>
            <RailPrefix mark={mark} />
          </Box>
          <Box flexDirection="column">{kept}</Box>
        </Box>
      )
    }
    case 'close': {
      // A live close is the synthetic "working" bottom edge of an open turn;
      // the feed's own close settles the run on `done` (or `failed`) + stats.
      // One row: either it is inside the window or it is not.
      if (clipTop > 0 || clipBottom > 0) return null
      const label = b.live ? 'working' : (b.label ?? 'done')
      const stats =
        !b.live && b.stats
          ? ` · ${fmtMs(b.stats.durationMs)} · llm ${fmtMs(b.stats.llmMs)} · tools ${fmtMs(b.stats.toolMs)}`
          : undefined
      return (
        <TurnLine
          side="close"
          label={label}
          tone={closeTone(label)}
          stats={stats}
          phase={phase}
          gradient={b.live === true}
          ellipsis={b.live === true}
          active={mark.active}
        />
      )
    }
    case 'meta':
      if (clipTop > 0 || clipBottom > 0) return null
      // ONE row, like the budget charged for it. A wrapped system line pushed
      // the rows below it down by one the budget never reserved, so at 40
      // columns `/help`'s entries split mid-sentence and the list overflowed.
      return (
        <Text color={b.err ? theme.err : theme.dim} wrap="truncate">
          {metaLine(b)}
        </Text>
      )
    default:
      // Render nothing for a kind this build does not know.
      return null
  }
}

/**
 * One system line, as drawn.
 *
 * A failure gets a marker as well as the tint: colour alone is invisible to a
 * colour-blind reader and to anyone piping the output, and the diagnosis has to
 * survive both. Exported for the same reason `fitStream` is — the renderer is not
 * reachable from a test that cannot see colour, so the decision is.
 */
export function metaLine(b: Extract<StreamBlock, { kind: 'meta' }>): string {
  return b.err ? `✗ ${b.text}` : b.text
}

/**
 * The tone of a turn's closing rail. A failed turn must not end in the accent
 * colour: that reads as "done" whatever word the rail carries.
 */
export function closeTone(label: string): 'accent' | 'err' {
  return label === 'failed' ? 'err' : 'accent'
}

/** Rail + the two-space body indent used inside a turn (open/close lines have their own). */
function RailPrefix({ mark }: { mark: RailMark }) {
  if (!mark.rail) return null
  return (
    <>
      <Text color={mark.active ? theme.accent : theme.line2}>{RAIL} </Text>
      <Text> </Text>
    </>
  )
}

/**
 * What the window's TOP EDGE inherited from the blocks it cut off.
 *
 * `fitStream` slices the transcript before it reaches the renderer, so a scan
 * over the visible blocks alone starts at depth 0: on a tall turn in a short
 * terminal every visible block read as OUTSIDE a turn, and the spine vanished
 * mid-turn (`rail` false for the text and tool cards below the cut) while the
 * indent collapsed back to the left margin. `railBaseAt` measures the blocks
 * above the window so the rail carries through the clip.
 */
export interface RailBase {
  /** Turn depth when the window starts (`> 0` ⇒ its first block is inside one). */
  depth: number
  /** Global index of the last `open` before the window (`-1` ⇒ none). */
  lastOpen: number
  /** Global index of the window's first block. */
  startIndex: number
}

export const RAIL_BASE: RailBase = { depth: 0, lastOpen: -1, startIndex: 0 }

/** The turn structure of `blocks[0…count)`, for `scanRails`’ `base`. */
export function railBaseAt(blocks: StreamBlock[], count: number): RailBase {
  let depth = 0
  let lastOpen = -1
  for (let i = 0; i < count && i < blocks.length; i++) {
    const b = blocks[i]!
    if (b.kind === 'open') {
      depth++
      lastOpen = i
    } else if (b.kind === 'close') {
      depth = Math.max(0, depth - 1)
    }
  }
  return { depth, lastOpen, startIndex: Math.min(count, blocks.length) }
}

/**
 * One scan over the blocks marking turn membership: everything from an `open`
 * to its matching `close` sits inside the frame (rail + indent). The turn that
 * is currently running (the last open, while `running`) gets the accent rail;
 * settled turns keep a dim spine.
 *
 * `base` carries what a sliced window's top edge cut off (see `RailBase`), so a
 * mid-turn viewport keeps the spine and the running turn keeps its accent.
 */
export function scanRails(
  blocks: StreamBlock[],
  running: boolean,
  base: RailBase = RAIL_BASE,
): RailMark[] {
  // The last open is measured across prefix AND window before mapping, so a
  // later open still makes earlier blocks of the same window non-active.
  let lastOpen = base.lastOpen
  for (let i = 0; i < blocks.length; i++)
    if (blocks[i]!.kind === 'open') lastOpen = base.startIndex + i
  let depth = base.depth
  return blocks.map((b, i) => {
    const at = base.startIndex + i
    if (b.kind === 'open') depth++
    const inside = depth > 0 || b.kind === 'open' || b.kind === 'close'
    if (b.kind === 'close') depth = Math.max(0, depth - 1)
    return {
      rail: inside && b.kind !== 'user' && b.kind !== 'meta',
      active: running && lastOpen >= 0 && at >= lastOpen,
    }
  })
}

/**
 * The living stream — one rendered line per block, bounded to the viewport.
 * While `running`, the last `open` block (the still-open turn) gets the rolling
 * gradient label and the accent rail; earlier turns' open corners already have
 * a close and stay static on the dim rail. `phase` is the frame counter from
 * the App's ticker.
 */
export function Stream({
  blocks,
  air,
  clipTop = 0,
  clipBottom = 0,
  firstIndex = 0,
  running = false,
  phase = 0,
  think = thinkCtxDefault,
  columns,
  railBase = RAIL_BASE,
}: {
  blocks: StreamBlock[]
  /**
   * Blank rows above each block, from `FitResult.air`. Optional: a caller that
   * renders a whole transcript (tests, previews) can omit it and the rhythm is
   * recomputed from `blocks` — the first block then gets none, which is right
   * for an unsliced list.
   */
  air?: number[]
  clipTop?: number
  clipBottom?: number
  /** The original index of `blocks[0]` in the FULL array (`FitResult.firstIndex`). */
  firstIndex?: number
  running?: boolean
  phase?: number
  think?: ThinkCtx
  columns?: number
  /**
   * Turn structure that the window's top edge cut off (`railBaseAt` on the full
   * list). Without it a mid-turn viewport in a short terminal loses the spine.
   * Callers that render a whole transcript can omit it.
   */
  railBase?: RailBase
}) {
  const marks = scanRails(blocks, running, railBase)
  // Which block the global keys act on: the LAST tool card / reasoning segment
  // the band draws. That is the rule the reducer uses (`toolIndexUpTo`), so the
  // hint is the answer to "what happens if I press it". Everything else gets
  // `click`, which reaches THAT block instead of the newest one.
  const hotTool = lastIndexOfKind(blocks, 'tool')
  const hotThink = lastIndexOfKind(blocks, 'thinking')
  return (
    <Box flexDirection="column">
      {blocks.map((b, i) => {
        const gap = air?.[i] ?? (i > 0 ? airBefore(blocks[i - 1], b) : 0)
        // At the top edge the budget may have cut INTO this block's air. Those
        // rows are height-1 entries at the head of its measurement, so drawing
        // fewer of them and passing the rest of the cut to the body is exactly
        // what `headClip` assumed.
        const hidden = i === 0 ? Math.min(gap, clipTop) : 0
        const drawn = gap - hidden
        return (
          <Box key={i} flexDirection="column" width="100%">
            {Array.from({ length: drawn }, (_, g) => (
              // A space, not an empty Text: an empty Text measures zero height
              // and would collapse a row the budget already reserved.
              <Text key={`air${g}`}> </Text>
            ))}
            <Box paddingX={1} width="100%">
              <Line
                b={b}
                index={firstIndex + i}
                clipTop={i === 0 ? clipTop - hidden : 0}
                clipBottom={i === blocks.length - 1 ? clipBottom : 0}
                phase={phase}
                animateOpen={marks[i]!.active}
                hot={
                  (b.kind === 'tool' && i === hotTool) || (b.kind === 'thinking' && i === hotThink)
                }
                mark={marks[i]!}
                think={think}
                columns={columns}
              />
            </Box>
          </Box>
        )
      })}
    </Box>
  )
}

/**
 * Columns the body band loses to its chrome, mirrored by the bordered band in
 * `app.tsx`: the frame's border (2) + a block's paddingX (2) + the turn rail
 * (2) + the thinking body's extra indent (2). The wrap budget in `blockLines`
 * MUST use the same number Ink actually folds at, or every long line under-
 * counts one visual row and the stream overflows its box (the 隔行抽稀 bug).
 */
export const BODY_CHROME_COLS = 8
/** Same for the rail-less blocks (user band, meta, tool lines): border + padding. */
export const BARE_CHROME_COLS = 4

/** Per-logical-line visual rows of a block (wrap-aware when `columns` given). */
function blockLineRows(
  b: StreamBlock,
  columns?: number,
  _index = -1,
  leading: Leading = STREAM_LEADING,
): number[] {
  switch (b.kind) {
    case 'thinking':
    case 'text': {
      if (!b.text) return []
      // Annotated lines, measured as they are drawn: prefix + segments. The
      // renderer uses the SAME annotate() call, so a divider or a `┃ ` prefix
      // cannot be charged in one place and omitted in the other.
      // The SAME width and the SAME leading as the renderer: what is measured
      // and what is drawn come out of one annotate() call.
      const w = bodyTextWidth(columns)
      const blockLeading = b.kind === 'text' ? leading : 1
      // The SAME `bodyText` the renderer uses, so the two cannot disagree about the
      // string — which is the property the old per-delta stage bought by running
      // before both, at the cost of corrupting every delta boundary.
      const src = b.kind === 'text' ? bodyText(b.text) : b.text
      return annotate(src, w, blockLeading).map((l) => lineRows(lineWidthText(l), w))
    }
    case 'user': {
      // One row per source line, right-aligned with the `❯ ` marker and padding.
      // The air above the turn is charged by `fitStream` (rhythm.ts), so it is
      // not part of this block's own height.
      const w = columns ? columns - BARE_CHROME_COLS : undefined
      const rows = b.text.split('\n').map((line) => lineRows(`❯  ${line} `, w))
      // The attachment row is drawn (see the `user` branch), so it is measured:
      // a row the renderer draws and the budget never charges is an overflow.
      if (b.attachments?.length) rows.push(1)
      return rows
    }
    default: {
      // Unknown kinds take no rows and must not throw: the feed can be newer
      // than this renderer, and `strWidth(undefined)` would blank the whole
      // frame instead of skipping one block.
      const sample = rowSample(b)
      if (!sample) return []
      // Measure PER LINE: `rowSample` may return several rows joined by `\n`
      // (a tool row is header + command + output). Passing the joined string to
      // `lineRows` would count it as ONE logical line and charge a single row —
      // the stream then overflows its band by however many rows were dropped.
      //
      // TRUNCATED blocks take exactly one row per line; a system line wraps.
      // That is how each one DRAWS (`wrap="truncate"` on the tool card, the turn
      // rails and the user row; a plain `<Text>` on `meta`), and the budget has to
      // agree or rows get reserved that the screen never fills — measured against
      // a real frame: at 60 columns a tool card was charged 6 rows and drew 4, so
      // a blank strip sat under the last block and click targeting was off by the
      // same amount. Truncating is the block's own business; how many ROWS it
      // occupies is the budget's, and for a truncated block that is its line count.
      if (b.kind === 'meta') {
        const w = columns ? columns - BARE_CHROME_COLS : undefined
        return sample.split('\n').map((line) => lineRows(line, w))
      }
      return sample.split('\n').map(() => 1)
    }
  }
}

/**
 * Per-rendered-row heights of a thinking segment: its header, the two "⋮ N
 * lines" edges, and the visible body lines — the WINDOW, never the whole text.
 */
function thinkRowHeights(
  b: StreamBlock,
  index: number,
  columns: number | undefined,
  ctx: ThinkCtx,
): number[] {
  if (b.kind !== 'thinking' || thinkModeFor(index, b, ctx) === 'collapsed') return [1]
  const cap = ctx.focusIndex === index && ctx.anim?.index !== index ? ctx.expandCap : ctx.streamCap
  const animLines = ctx.anim?.index === index ? ctx.anim.lines : undefined
  const w = thinkWindow(b.text, cap, ctx.offset, ctx.follow, animLines)
  const bodyWidth = columns ? columns - BODY_CHROME_COLS : undefined
  return [
    1,
    ...(w.above > 0 ? [1] : []),
    ...w.lines.map((line) => lineRows(line, bodyWidth)),
    ...(w.below > 0 ? [1] : []),
  ]
}

/** Row heights of a block as it renders right now (ctx-aware for thinking). */
/** Exported for the scroll-window tests: the per-line heights a clip has to work with. */
export function blockRowHeights(
  b: StreamBlock,
  index: number,
  columns?: number,
  ctx?: ThinkCtx,
  leading: Leading = STREAM_LEADING,
): number[] {
  if (b.kind === 'thinking' && ctx) return thinkRowHeights(b, index, columns, ctx)
  return blockLineRows(b, columns, index, leading)
}

/** Number of terminal rows a block occupies (text may contain `\n`s). */
export function blockLines(
  b: StreamBlock,
  columns?: number,
  ctx?: ThinkCtx,
  index = -1,
  leading: Leading = STREAM_LEADING,
): number {
  return blockRowHeights(b, index, columns, ctx, leading).reduce((a, c) => a + c, 0)
}

/**
 * Logical lines to drop from a block's head so no kept line starts above the
 * `offset`-th visual row. A line straddling the cut is dropped whole (Ink
 * cannot split one logical line), so the result never under-clips.
 */
function headClip(lines: number[], offset: number): number {
  let acc = 0
  let drop = 0
  for (const h of lines) {
    if (acc < offset) {
      drop++
      acc += h
    } else break
  }
  return drop
}

/**
 * Mirror of `headClip` for the tail: drop trailing logical lines that extend
 * past `keepEdge` visual rows (`keepEdge` = block height − overflow).
 */
function tailClip(lines: number[], overflow: number): number {
  if (overflow <= 0) return 0
  const ends: number[] = []
  let a = 0
  for (const h of lines) {
    a += h
    ends.push(a)
  }
  const keepEdge = a - overflow
  let drop = 0
  for (let i = lines.length - 1; i >= 0 && ends[i]! > keepEdge; i--) drop++
  return drop
}

/**
 * Representative rendered string of a one-row block (open/close/user/tool/
 * meta), used to wrap-count its visual rows on narrow terminals.
 */
function rowSample(b: StreamBlock): string {
  switch (b.kind) {
    case 'user':
      return `❯ ${b.text}`
    case 'open':
      return `┃ ── ${b.label} ${'─'.repeat(24)}`
    case 'close': {
      const label = b.live ? 'working …' : (b.label ?? 'done')
      const stats =
        !b.live && b.stats
          ? ` · ${fmtMs(b.stats.durationMs)} · llm ${fmtMs(b.stats.llmMs)} · tools ${fmtMs(b.stats.toolMs)}`
          : ''
      return `┃ ${'─'.repeat(8)} ${label}${stats} ──`
    }
    case 'tool': {
      // The row is up to three things now — header, command, and output — so the
      // sample must carry all of them. Joining with newlines lets the shared
      // wrap-counter measure each line exactly as the renderer draws it; a
      // one-line sample here would under-count and overflow the body band.
      const lines = [
        `┃   ● ${b.name} ${b.status === 'run' ? 'running' : b.status}${
          b.durationMs !== undefined ? ` · ${fmtMs(b.durationMs)}` : ''
        }`,
      ]
      if (b.note) lines.push(`   ${b.note}`)
      const out = toolDrawLines(b)
      // Carry the actual TEXT, not a bare marker: the width is what decides
      // how many rows a line wraps into, so measuring a marker instead of the
      // content under-counts every line long enough to fold.
      for (const line of out.lines) lines.push(`   │ ${line}`)
      if (out.hidden > 0)
        lines.push(
          `   │ ⋯ ${out.hidden} ${out.where === 'tail' ? 'earlier' : 'more'} · ctrl+o expand`,
        )
      if (b.hooks?.length) {
        lines.push(`   │ ${b.hooks.map((h) => `${h.name} ${h.status}`).join(' · ')}`)
      }
      if (b.expanded && b.output) lines.push('   │ ctrl+o collapse')
      return lines.join('\n')
    }
    case 'meta':
      // The SAME string the renderer draws, marker included: the row budget is a
      // measurement, and a marker the estimator does not know about is width it
      // does not reserve.
      return metaLine(b)
    case 'thinking':
    case 'text':
      // Multi-line bodies are counted per line in blockLines, never via here.
      return ''
    default:
      // An unknown block kind (a newer feed, a plugin) must not take the whole
      // frame down: `strWidth(undefined)` throws, which Ink turns into a blank
      // screen. Measure it as nothing and let the renderer skip it.
      return ''
  }
}

export interface FitResult {
  blocks: StreamBlock[]
  /**
   * Blank rows to draw ABOVE each visible block (same order as `blocks`).
   *
   * Computed by `fitStream` from the full list and sliced with the window: the
   * old renderer derived the turn gap from a block's index in the SLICED array,
   * so scrolling a user line to the top made it look like the first block and
   * lost the two rows the budget had charged. Passing the numbers removes the
   * guess. The first entry may be partly consumed by `clipTop`.
   */
  air: number[]
  clipTop: number
  clipBottom: number
  /** The ORIGINAL index of `blocks[0]`, for callers that need full-list position. */
  firstIndex: number
  /**
   * One entry per DRAWN row: the index (in `blocks`) of the block that owns it.
   *
   * This is the click map. It has to be produced HERE, from the same heights the
   * budget just used, because a map derived separately would drift from the
   * drawing by a row and a click would hit the block above the one pointed at —
   * worse than having no click support. Rows the window has nothing for are not
   * in it: a click past the end does nothing rather than hitting the last block.
   */
  rowOwners: number[]
  /**
   * The largest useful offset: rows of content beyond the window. The renderer
   * clamps to it, and callers hand it to whoever owns the offset so the stored
   * value cannot drift past it (see AppState.scrollLimit).
   */
  maxScroll: number
}

/**
 * Select the suffix of blocks that fits `budget` rows again, anchoring the
 * newest content at the bottom. `scroll` browses upward (a line offset from the
 * bottom). When a single block is taller than the window its top lines are
 * dropped (clipTop) and, when scrolled, its tail lines too (clipBottom), so the
 * stream never overflows the pinned footer. `columns` (the terminal width)
 * enables wrap-aware row counting — CJK/long lines fold into extra visual rows
 * that must consume budget too; without it each line counts as one row.
 */
export function fitStream(
  blocks: StreamBlock[],
  budget: number,
  scroll = 0,
  columns?: number,
  ctx?: ThinkCtx,
  leading: Leading = STREAM_LEADING,
): FitResult {
  const n = blocks.length
  if (n === 0 || budget <= 0)
    return {
      blocks: [],
      air: [],
      clipTop: 0,
      clipBottom: 0,
      firstIndex: 0,
      rowOwners: [],
      maxScroll: 0,
    }
  // Air belongs to the block BELOW it and is measured here — from the full
  // list, before slicing — so the renderer never has to guess from an index and
  // the scroll window can neither invent nor lose a turn break.
  const air = blocks.map((b, i) => airBefore(blocks[i - 1], b))
  const lineHeights = blocks.map((b, i) => {
    const own = blockRowHeights(b, i, columns, ctx, leading)
    const gap = air[i] ?? 0
    return gap > 0 ? [...Array.from({ length: gap }, () => 1), ...own] : own
  })
  const heights = lineHeights.map((ls) => ls.reduce((a, c) => a + c, 0))
  const total = heights.reduce((a, b) => a + b, 0)
  const maxScroll = Math.max(0, total - budget)
  const s = Math.min(Math.max(0, scroll), maxScroll)
  const bottom = total - s
  const top = Math.max(0, bottom - budget)

  let acc = 0
  let start = 0
  let clipTop = 0
  for (let i = 0; i < n; i++) {
    const h = heights[i]!
    if (acc + h > top) {
      start = i
      // Convert the visual-row cut into whole logical lines (wrap-aware).
      clipTop = headClip(lineHeights[i]!, top - acc)
      break
    }
    acc += h
  }

  // `acc` is deliberately NOT reset: the loop above left it holding the rows
  // ABOVE `start`, which is the frame `bottom` is measured in. Resetting it made
  // the running total relative while the target stayed absolute, so the window ran
  // past the band whenever the remaining content was long enough to hide it.
  let end = n - 1
  let clipBottom = 0
  for (let i = start; i < n; i++) {
    const h = heights[i]!
    acc += h
    if (acc >= bottom) {
      end = i
      clipBottom = tailClip(lineHeights[i]!, acc - bottom)
      break
    }
  }

  // The click map: one label per DRAWN row, holding the local index of the block
  // that owns it.
  //
  // `lineHeights[i]` already INCLUDES that block's air (it is prepended above),
  // which is also what `clipTop` counts into — so slicing these arrays is exactly
  // what the renderer does: it hides the first `min(gap, clipTop)` air rows and
  // passes `clipTop - hidden` to the body, and the two together are just
  // `lineHeights[start].slice(clipTop)`. Slicing here keeps the map and the frame
  // on one arithmetic by construction.
  const rowOwners: number[] = []
  for (let i = start; i <= end; i++) {
    const local = i - start
    const ls = lineHeights[i]!
    const top = i === start ? clipTop : 0
    const bottom = i === end ? clipBottom : 0
    const stop = Math.max(top, ls.length - bottom)
    for (let r = top; r < stop; r++) rowOwners.push(local)
  }

  return {
    blocks: blocks.slice(start, end + 1),
    air: air.slice(start, end + 1),
    clipTop,
    clipBottom,
    firstIndex: start,
    rowOwners,
    maxScroll,
  }
}
