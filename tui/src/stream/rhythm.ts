/**
 * Vertical rhythm for the transcript.
 *
 * A terminal row is the only unit of space, so the layout speaks in whole rows.
 * The old policy had one special case (two rows above a user message) and
 * nothing between the other kinds: a tool's last output row touched the first
 * line of the answer, the answer touched the closing rail, and two turns were
 * separated only because the user line happened to be right-aligned. Long
 * sessions read as one grey wall.
 *
 * The rule here is RELATIONSHIP, not uniformity:
 *
 *   0 — same batch. Consecutive tool calls, consecutive system lines, a note
 *       attached to the tool above it. These are one thought.
 *   1 — a new voice INSIDE a turn: reasoning → tools → answer → the closing
 *       rail. One row, because they belong to the same turn.
 *   3 — a new TURN. The user message is a page break; three rows is enough to
 *       read as one without the rule-plus-padding monument a GUI would use.
 *
 * Why not a hairline above every turn? The rail already draws the turn's edges;
 * a second horizontal line would fight it and add a glyph to every break. Space
 * is the ornament, and it costs nothing to read — only rows, which the budget
 * charges honestly (see `fitStream`).
 *
 * The gap belongs to the block that FOLLOWS it: it is part of that block's
 * height, so clipping at the top edge can drop the air before it drops content,
 * and the renderer and the row budget read the same number. `USER_GAP` used to
 * be computed from an index in the RENDERER, which broke as soon as the window
 * was sliced; here it is computed once, from the full block list.
 */
import type { StreamBlock } from '../ui-state/model.js'

/** Air in terminal rows. See the policy above. */
export const STREAM_AIR = {
  /** Between turns. */
  turn: 3,
  /** Between voices inside a turn. */
  between: 1,
  /** Inside a batch. */
  tight: 0,
} as const

/**
 * Blank rows to draw above `b`, given the block before it.
 *
 * `prev` is the block in the FULL transcript, not in the visible window: a turn
 * gap must not appear or vanish because a scroll moved the user line to the top.
 */
export function airBefore(prev: StreamBlock | undefined, b: StreamBlock): number {
  if (!prev) return 0
  // A user message IS the turn break.
  if (b.kind === 'user') return STREAM_AIR.turn
  // The turn's top rail sits just below the message: one row so the band does
  // not touch the rail.
  if (b.kind === 'open') return STREAM_AIR.between
  // The closing rail is the turn's underline. It hugs an empty turn (nothing
  // was said) and gets air when it closes real content.
  if (b.kind === 'close') {
    return prev.kind === 'user' || prev.kind === 'open' ? STREAM_AIR.tight : STREAM_AIR.between
  }
  // A batch of tool calls is one block of work; so is a run of system lines,
  // and a note about the tool above it belongs to that tool.
  if (b.kind === 'tool' && prev.kind === 'tool') return STREAM_AIR.tight
  if (b.kind === 'meta' && (prev.kind === 'meta' || prev.kind === 'tool')) {
    return STREAM_AIR.tight
  }
  return STREAM_AIR.between
}
