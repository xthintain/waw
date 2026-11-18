import { lerpColor } from './gradient.js'
import { theme } from '../theme.js'

import { normalizeMarkdown } from '../lib/normalize-markdown.js'

import { bodyText } from './body-text.js'

import { THINK_EXPAND_LINES, THINK_STREAM_LINES } from '../ui-state/model.js'

import type { StreamBlock, ThinkView } from '../ui-state/model.js'

/**
 * Text width available to one annotated body line (undefined ⇒ unknown).
 *
 * ONE expression for both consumers: the renderer folds/splits against it and
 * the row budget measures against it. Two slightly different widths is exactly
 * how a line under-counts one row and the stream overflows its box. The floor
 * keeps a divider sane on a very narrow terminal; it is part of the shared
 * value, so it cannot shift one side without the other.
 */

export interface RailMark {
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

export function thinkModeFor(index: number, b: StreamBlock, ctx: ThinkCtx): ThinkMode {
  if (b.kind !== 'thinking') return 'collapsed'
  // Mid-transition the body is drawn even though the segment has settled.
  if (ctx.anim?.index === index) return 'window'
  if (ctx.focusIndex === index) return 'window'
  // A window is for LIVE reasoning only. Once the run is over every segment is
  // history — including the last one, which never gets an `ms` because nothing
  // follows it to trigger the settle. Before this, a finished turn kept ten rows
  // of grey reasoning above a two-line answer (and a reloaded session kept them
  // forever), which was the densest thing on screen.
  if (!ctx.running) return 'collapsed'
  // During a run, a segment with no span is the one still streaming.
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
export function thinkTotalLines(b: StreamBlock): number {
  return b.kind === 'thinking' && b.text ? b.text.split('\n').length : 0
}

/** Text chars of a segment — what `1.2k chars` reports. */
export function thinkChars(b: StreamBlock): number {
  return b.kind === 'thinking' ? b.text.length : 0
}

/** Triangle wave in 0..1 over `period` phases — the shimmer/breathe source. */
export function wave(phase: number, period: number): number {
  const k = ((phase % period) + period) % period
  const half = period / 2
  return k < half ? k / half : (period - k) / half
}

/** Line colour of the reasoning body: a highlight travelling down the lines. */
export function shimmerColor(line: number, phase: number): string {
  const w = wave(line * 2 - phase, 16)
  return lerpColor(theme.thinkTrough, theme.thinkCrest, 0.35 + 0.65 * w)
}

/** Header colour: a slower breath between the deep and bright violets. */
export function breatheColor(phase: number): string {
  return lerpColor(theme.thinkTrough, theme.think, 0.35 + 0.65 * wave(phase, 22))
}

/**
 * A reasoning segment: a one-line summary once settled, or a capped window with
 * a live header while streaming / expanded. Every row keeps the turn rail so
 * the frame column stays unbroken; the body is nested two extra columns.
 */
