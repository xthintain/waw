import type { ReactNode } from 'react'
import { Box, Text } from 'ink'
import { theme } from '../theme.js'
import { normalizeMarkdown } from '../lib/normalize-markdown.js'
import { bodyText } from './body-text.js'
import { annotate, clipLines, lineWidthText } from './annotate.js'
import { toneColor } from './tone.js'
import { STREAM_LEADING, type Leading } from './leading.js'

export { normalizeMarkdown }
import { toolStyle } from './tool-icon.js'
import { toolCommandSegs, toolDrawLines } from './tool-row.js'
import { fmtCount, fmtMs } from '../lib/format.js'
import { lineRows } from '../lib/ea-width.js'
import { THINK_EXPAND_LINES, THINK_STREAM_LINES } from '../ui-state/model.js'
import type { StreamBlock, ToolStatus, ThinkView } from '../ui-state/model.js'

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

const toolColor: Record<ToolStatus, string> = {
  run: theme.warn,
  done: theme.ok,
  err: theme.err,
}

function Tool({ b }: { b: Extract<StreamBlock, { kind: 'tool' }> }) {
  const c = toolColor[b.status]
  // Category icon + category colour, mirroring the web app's tool cards. The
  // status still owns the badge, so "what ran" and "how it went" stay separable.
  const style = toolStyle(b.name)
  const out = toolDrawLines(b)
  return (
    <Box flexDirection="column">
      {/* One <Text>, nested spans — see the text branch: sibling <Text>s in a
          <Box> are flex items that shrink and chop when the row runs out of room. */}
      <Text wrap="truncate">
        <Text>{style.icon} </Text>
        <Text color={style.color} bold>
          {b.name}
        </Text>
        <Text color={c}> {b.status === 'run' ? '●' : b.status === 'done' ? '✓' : '✗'}</Text>
        <Text color={theme.dim}>
          {' '}
          {b.status === 'run' ? 'running' : b.status}
          {b.durationMs !== undefined ? ` · ${fmtMs(b.durationMs)}` : ''}
        </Text>
      </Text>
      {/* The command that ran: verb, switches, quoted argument. */}
      {b.note ? (
        <Text wrap="truncate">
          <Text color={theme.dim}>{'   '}</Text>
          {toolCommandSegs(b.note).map((s, i) => (
            <Text key={i} color={toneColor(s.tone)} bold={s.tone === 'name'}>
              {s.text}
            </Text>
          ))}
        </Text>
      ) : null}
      {/* What came back. A failure tones the whole block, so the eye lands on
          the error rather than reading six lines to find it. */}
      {out.lines.map((line, i) => (
        <Text key={i} wrap="truncate">
          <Text color={theme.dim}>{'   ⎿ '}</Text>
          <Text color={b.status === 'err' ? theme.err : toneColor('out')}>{line}</Text>
        </Text>
      ))}
      {out.hidden > 0 ? (
        <Text wrap="truncate">
          <Text color={theme.dim}>{'   ⎿ '}</Text>
          <Text
            color={theme.dim}
          >{`⋯ ${out.hidden} ${out.where === 'tail' ? 'earlier' : 'more'} · ctrl+o expand`}</Text>
        </Text>
      ) : null}
      {b.expanded && b.output ? (
        <Text wrap="truncate">
          <Text color={theme.dim}>{'   ⎿ '}</Text>
          <Text color={theme.dim}>{'ctrl+o collapse'}</Text>
        </Text>
      ) : null}
    </Box>
  )
}

/** Linear interpolation between two `#rrggbb` colors. */
function lerpColor(a: string, b: string, t: number): string {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16))
  const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16))
  const mix = pa.map((v, i) => Math.round(v + (pb[i]! - v) * t))
  return '#' + mix.map((v) => v.toString(16).padStart(2, '0')).join('')
}

/**
 * The label's rolling ramp — accent → sky → think → accent, sampled at `STEPS`
 * colors so a word reads as a smooth gradient instead of three hard bands.
 * Built once; the frame `phase` simply rotates which sample each letter shows.
 */
const STEPS = 12
const RAMP: string[] = (() => {
  const stops = [theme.accent, theme.tool, theme.think] as const
  const per = STEPS / stops.length
  const out: string[] = []
  for (let s = 0; s < stops.length; s++) {
    const a = stops[s]!
    const b = stops[(s + 1) % stops.length]!
    for (let k = 0; k < per; k++) out.push(lerpColor(a, b, k / per))
  }
  return out
})()

/**
 * Pure: the ramp color for the letter at `i` of a `len`-letter word at frame
 * `phase`. Advancing the phase shifts every letter one ramp step, so the
 * gradient appears to flow across the label while the agent is working.
 */
export function gradientColor(i: number, len: number, phase: number): string {
  const t = len <= 1 ? 0 : i / (len - 1)
  const idx = (Math.round(t * (RAMP.length - 1)) + phase) % RAMP.length
  return RAMP[idx]!
}

/** Render `text` as a per-letter colored gradient (bold, like the static label). */
function gradientText(text: string, phase: number) {
  const len = text.length
  if (len === 0) return null
  return (
    <Text>
      {[...text].map((ch, i) => (
        <Text key={i} color={gradientColor(i, len, phase)} bold>
          {ch}
        </Text>
      ))}
    </Text>
  )
}

/**
 * The turn frame's left rail. `┃` (U+2503) sits in the same code block as the
 * `─` used for the lines — plain narrow width everywhere, unlike the old `◈`
 * whose East-Asian-Ambiguous width made CJK terminals draw the frame askew.
 * Active turn → accent; settled turns dim to a quiet spine.
 */
const RAIL = '┃'
/** Blank rows between the previous answer and your next message. */
export const USER_GAP = 2
/** Width of a rail prefix, used to indent the lines after the first. */
const RAIL_INDENT = '  '

/** Per-block turn-frame info computed by one scan in `Stream`. */
interface RailMark {
  /** Inside an agent turn (open…close) — draw the rail prefix. */
  rail: boolean
  /** Part of the turn that is currently running — rail/lines get accent. */
  active: boolean
}

/**
 * Everything the thinking renderer (and the row budget) needs to know about the
 * pager. Passed down from the App so the render and `blockLines` can never
 * disagree about how many rows a segment occupies.
 */
export interface ThinkCtx {
  /** A run is live — segments without a settled span shimmer and follow the tail. */
  running: boolean
  /** The expanded segment's block index, or null when none is open. */
  focusIndex: number | null
  /** First visible logical line of the focused segment (ignored while following). */
  offset: number
  /** Pin the window to the segment's tail (streaming follow). */
  follow: boolean
  /** Visible-line caps: streaming vs user-expanded. */
  streamCap: number
  expandCap: number
  /** One-shot collapse/expand animation: which segment, how it is moving, and
   *  how many body lines to draw this frame. */
  anim: { index: number; lines: number; kind: 'collapse' | 'expand' } | null
}

/** Defaults: no pager open, streaming cap, no animation. */
export const thinkCtxDefault: ThinkCtx = {
  running: false,
  focusIndex: null,
  offset: 0,
  follow: false,
  streamCap: THINK_STREAM_LINES,
  expandCap: THINK_EXPAND_LINES,
  anim: null,
}

/** Build the ctx from a reducer view (null view ⇒ a streaming segment, if any). */
export function thinkCtxFor(
  running: boolean,
  view: ThinkView | null,
  anim: ThinkCtx['anim'] = null,
): ThinkCtx {
  return {
    running,
    focusIndex: view?.focus ? view.index : null,
    offset: view?.offset ?? 0,
    follow: view?.follow ?? running,
    streamCap: THINK_STREAM_LINES,
    expandCap: THINK_EXPAND_LINES,
    anim,
  }
}

/** How a thinking segment renders right now. */
type ThinkMode = 'collapsed' | 'window'

function thinkModeFor(index: number, b: StreamBlock, ctx: ThinkCtx): ThinkMode {
  if (b.kind !== 'thinking') return 'collapsed'
  // Mid-transition the body is drawn even though the segment has settled.
  if (ctx.anim?.index === index) return 'window'
  if (ctx.focusIndex === index) return 'window'
  // A settled segment carries its span; anything without one is still streaming
  // (and therefore shows the capped follow window).
  return b.ms === undefined && b.text ? 'window' : 'collapsed'
}

export interface ThinkWindow {
  total: number
  lines: string[]
  above: number
  below: number
}

/**
 * The visible slice of a reasoning segment. `cap` is in LOGICAL lines; `follow`
 * pins to the tail (streaming), otherwise `offset` is clamped into range.
 * `animLines` overrides the visible count during collapse/expand transitions.
 */
export function thinkWindow(
  text: string,
  cap: number,
  offset: number,
  follow: boolean,
  animLines?: number,
): ThinkWindow {
  const all = text ? normalizeMarkdown(bodyText(text)).split('\n') : []
  const total = all.length
  const visible = Math.max(0, Math.min(cap, animLines ?? cap))
  const maxOffset = Math.max(0, total - visible)
  const start = follow ? maxOffset : Math.min(Math.max(0, offset), maxOffset)
  const end = Math.min(total, start + visible)
  return { total, lines: all.slice(start, end), above: start, below: total - end }
}

/** Logical-line count of a segment (its content size, unclipped). */
function thinkTotalLines(b: StreamBlock): number {
  return b.kind === 'thinking' && b.text ? b.text.split('\n').length : 0
}

/** Text chars of a segment — what `1.2k chars` reports. */
function thinkChars(b: StreamBlock): number {
  return b.kind === 'thinking' ? b.text.length : 0
}

/** Triangle wave in 0..1 over `period` phases — the shimmer/breathe source. */
function wave(phase: number, period: number): number {
  const k = ((phase % period) + period) % period
  const half = period / 2
  return k < half ? k / half : (period - k) / half
}

/** Line colour of the reasoning body: a highlight travelling down the lines. */
function shimmerColor(line: number, phase: number): string {
  const w = wave(line * 2 - phase, 16)
  return lerpColor(theme.thinkTrough, theme.thinkCrest, 0.35 + 0.65 * w)
}

/** Header colour: a slower breath between the deep and bright violets. */
function breatheColor(phase: number): string {
  return lerpColor('#5E539E', theme.think, 0.35 + 0.65 * wave(phase, 22))
}

/**
 * A reasoning segment: a one-line summary once settled, or a capped window with
 * a live header while streaming / expanded. Every row keeps the turn rail so
 * the frame column stays unbroken; the body is nested two extra columns.
 */
function ThinkBlock({
  b,
  index,
  ctx,
  phase,
  mark,
  clipTop = 0,
  clipBottom = 0,
}: {
  b: Extract<StreamBlock, { kind: 'thinking' }>
  index: number
  ctx: ThinkCtx
  phase: number
  mark: RailMark
  clipTop?: number
  clipBottom?: number
}) {
  const railColor = mark.active ? theme.accent : theme.line2
  const mode = thinkModeFor(index, b, ctx)
  const total = thinkTotalLines(b)
  const chars = thinkChars(b)
  const rail = <Text color={railColor}>{RAIL} </Text>

  if (mode === 'collapsed') {
    const meta = [b.ms !== undefined ? fmtMs(b.ms) : undefined, `${fmtCount(chars)} chars`]
      .filter(Boolean)
      .join(' · ')
    return (
      <Text>
        {rail}
        <Text color={theme.dim}>{'┊ '}</Text>
        <Text color={theme.dim}>{`thought · ${meta}`}</Text>
        {total > 1 ? <Text color={theme.dim}>{'   ctrl+e expand'}</Text> : null}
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
  mark = { rail: false, active: false },
  think = thinkCtxDefault,
  columns,
}: {
  b: StreamBlock
  index: number
  clipTop?: number
  clipBottom?: number
  phase?: number
  animateOpen?: boolean
  mark?: RailMark
  think?: ThinkCtx
  /** Body width for width-aware structure (divider length). */
  columns?: number
}) {
  switch (b.kind) {
    case 'user':
      // Your own message sits on the RIGHT, like the echo of what you typed.
      // Each source line is right-aligned separately (a multi-line paste stays a
      // block), and only later turns get USER_GAP blank rows above them.
      //
      // The row width is EXPLICIT: `width="100%"` resolves against a chain of
      // non-stretching boxes (Ink defaults to align-items: flex-start), so the
      // percentage buys nothing and the row would stay left-aligned.
      return (
        <Box flexDirection="column">
          {Array.from({ length: index > 0 ? USER_GAP : 0 }, (_, i) => (
            <Text key={`gap${i}`}> </Text>
          ))}
          {b.text.split('\n').map((line, i) => (
            <Box
              key={i}
              width={columns === undefined ? undefined : Math.max(8, columns - BARE_CHROME_COLS)}
              justifyContent="flex-end"
            >
              <Text bold color={theme.ink}>
                <Text color={theme.accent}>❯ </Text>
                <Text backgroundColor={theme.userband}>{' ' + line + ' '}</Text>
              </Text>
            </Box>
          ))}
          {b.attachments?.length ? (
            <Box
              width={columns === undefined ? undefined : Math.max(8, columns - BARE_CHROME_COLS)}
              justifyContent="flex-end"
            >
              <Text color={theme.dim}>
                {'↳ '}
                {b.attachments.map((a) => a.name).join(', ')}
              </Text>
            </Box>
          ) : null}
        </Box>
      )
    case 'open':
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
      return <ThinkBlock b={b} index={index} ctx={think} phase={phase} mark={mark} />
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
    case 'tool':
      return (
        <Box>
          {/* The rail is a fixed-width marker: pin it so a long tool name can
              never shrink it into a chopped glyph. */}
          <Box flexShrink={0}>
            <RailPrefix mark={mark} />
          </Box>
          <Tool b={b} />
        </Box>
      )
    case 'close': {
      // A live close is the synthetic "working" bottom edge of an open turn;
      // the feed's own close settles the run on `done` (or `failed`) + stats.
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
      return <Text color={b.err ? theme.err : theme.dim}>{metaLine(b)}</Text>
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
 * One scan over the blocks marking turn membership: everything from an `open`
 * to its matching `close` sits inside the frame (rail + indent). The turn that
 * is currently running (the last open, while `running`) gets the accent rail;
 * settled turns keep a dim spine.
 */
export function scanRails(blocks: StreamBlock[], running: boolean): RailMark[] {
  let lastOpen = -1
  for (let i = 0; i < blocks.length; i++) if (blocks[i]!.kind === 'open') lastOpen = i
  let depth = 0
  return blocks.map((b, i) => {
    if (b.kind === 'open') depth++
    const inside = depth > 0 || b.kind === 'open' || b.kind === 'close'
    if (b.kind === 'close') depth = Math.max(0, depth - 1)
    return {
      rail: inside && b.kind !== 'user' && b.kind !== 'meta',
      active: running && lastOpen >= 0 && i >= lastOpen,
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
  clipTop = 0,
  clipBottom = 0,
  firstIndex = 0,
  running = false,
  phase = 0,
  think = thinkCtxDefault,
  columns,
}: {
  blocks: StreamBlock[]
  clipTop?: number
  clipBottom?: number
  /**
   * The original index of `blocks[0]` in the FULL array (`FitResult.firstIndex`).
   * Rows whose height depends on a block's position among all blocks — the user
   * turn's gap — must be decided from this, not from the sliced index.
   */
  firstIndex?: number
  running?: boolean
  phase?: number
  think?: ThinkCtx
  columns?: number
}) {
  const marks = scanRails(blocks, running)
  return (
    <Box flexDirection="column">
      {blocks.map((b, i) => (
        <Box key={i} paddingX={1} width="100%">
          <Line
            b={b}
            index={firstIndex + i}
            clipTop={i === 0 ? clipTop : 0}
            clipBottom={i === blocks.length - 1 ? clipBottom : 0}
            phase={phase}
            animateOpen={marks[i]!.active}
            mark={marks[i]!}
            think={think}
            columns={columns}
          />
        </Box>
      ))}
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
  index = -1,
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
      // One row per source line, right-aligned with the `❯ ` marker and padding,
      // plus the blank rows that separate this turn from the previous answer.
      const w = columns ? columns - BARE_CHROME_COLS : undefined
      const gap = Array.from({ length: index > 0 ? USER_GAP : 0 }, () => 1)
      const body = b.text.split('\n').map((line) => lineRows(`❯  ${line} `, w))
      return [...gap, ...body]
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
      const w = columns ? columns - BARE_CHROME_COLS : undefined
      return sample.split('\n').map((line) => lineRows(line, w))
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
      // Carry the actual TEXT, not a bare `⎿` marker: the width is what decides
      // how many rows a line wraps into, so measuring a marker instead of the
      // content under-counts every line long enough to fold.
      for (const line of out.lines) lines.push(`   ⎿ ${line}`)
      if (out.hidden > 0)
        lines.push(
          `   ⎿ ⋯ ${out.hidden} ${out.where === 'tail' ? 'earlier' : 'more'} · ctrl+o expand`,
        )
      if (b.expanded && b.output) lines.push('   ⎿ ctrl+o collapse')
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
  clipTop: number
  clipBottom: number
  /**
   * The ORIGINAL index of `blocks[0]` — the window's start in the full array.
   *
   * The renderer needs it because some rows depend on a block's position among ALL
   * blocks, not among the visible ones: a user turn carries USER_GAP blank rows above
   * it unless it is the very first block. `blocks` is already SLICED, so its own
   * indices restart at 0 and a user turn scrolled to the top would look like the first
   * block and lose two rows the budget had charged for it — the spacing lurched as the
   * window moved. This lets the renderer ask the position the MEASUREMENT used.
   */
  firstIndex: number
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
    return { blocks: [], clipTop: 0, clipBottom: 0, firstIndex: 0, maxScroll: 0 }
  const lineHeights = blocks.map((b, i) => blockRowHeights(b, i, columns, ctx, leading))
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

  return { blocks: blocks.slice(start, end + 1), clipTop, clipBottom, firstIndex: start, maxScroll }
}
