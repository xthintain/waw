/**
 * The two lines under a tool row: the command that ran, and what came back.
 *
 * Kept out of `Stream.tsx` because the row budget must charge exactly what the
 * renderer draws, and the only way to guarantee that is for both to read the
 * same pure functions. A block that draws three lines while the budget counts
 * one overflows the body band — the bug this module's tests exist to prevent.
 */
import type { Seg } from './annotate.js'

/** How many output lines a collapsed tool row shows. */
export const TOOL_OUTPUT_LINES = 6

/** A quoted argument: double or single, to its closing twin. */
const QUOTED_RE = /^"[^"]*"|^'[^']*'/
/** A flag: `-x`, `--long`, or `--long=value`. */
const FLAG_RE = /^-{1,2}[A-Za-z][\w-]*(?:=[^\s]+)?/
/** A bare word: a command name or an unquoted argument. */
const WORD_RE = /^[^\s'"]+/

/**
 * Tone one command line as `verb <flags> "arguments"`.
 *
 * The shape is what a reader scans for: which program, with what switches, over
 * what target. Quoted runs become strings (that is what the quotes mean);
 * unquoted words stay names, so a filename is not dressed up as a literal.
 */
export function toolCommandSegs(command: string): Seg[] {
  const out: Seg[] = []
  let i = 0
  while (i < command.length) {
    const rest = command.slice(i)

    const space = /^\s+/.exec(rest)
    if (space) {
      out.push({ text: space[0], tone: 'text' })
      i += space[0].length
      continue
    }

    const flag = FLAG_RE.exec(rest)
    if (flag) {
      out.push({ text: flag[0], tone: 'flag' })
      i += flag[0].length
      continue
    }

    const quoted = QUOTED_RE.exec(rest)
    if (quoted) {
      out.push({ text: quoted[0], tone: 'str' })
      i += quoted[0].length
      continue
    }

    const word = WORD_RE.exec(rest)
    if (word) {
      out.push({ text: word[0], tone: 'name' })
      i += word[0].length
      continue
    }

    // A lone quote or other oddity: keep the character rather than dropping it.
    out.push({ text: rest[0]!, tone: 'text' })
    i += 1
  }
  return out
}

export interface ToolOutput {
  /** The lines to draw, already capped. */
  lines: string[]
  /** How many lines are not drawn — 0 when the output fits. */
  hidden: number
}

/**
 * Bound the output to the visible cap.
 *
 * Tool output reaches 32 KB (`DEFAULT_MAX_OUTPUT`), so one `Get-ChildItem
 * -Recurse` would otherwise push the whole conversation off the frame. Trailing
 * blank lines are dropped first: they cost a row and carry nothing, and counting
 * them as "hidden" would overstate what the reader is missing.
 */
export function toolOutputLines(output: string | undefined, cap = TOOL_OUTPUT_LINES): ToolOutput {
  if (!output) return { lines: [], hidden: 0 }
  const all = output.split('\n')
  // Drop trailing blanks only — interior blanks separate real content.
  let end = all.length
  while (end > 0 && all[end - 1]!.trim() === '') end -= 1
  const body = all.slice(0, end)
  return {
    lines: body.slice(0, cap),
    hidden: Math.max(0, body.length - cap),
  }
}
