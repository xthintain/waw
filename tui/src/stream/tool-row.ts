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

/** Which end of an output the cap keeps. */
export type OutputEnd = 'head' | 'tail'

/**
 * What a tool row draws under it — the ONE place that decides it.
 *
 * Both the renderer and the row-budget estimator call this, which is what keeps
 * them in agreement (a block that draws three lines while the budget counts one
 * overflows the body band).
 *
 * The end matters, and it is chosen by OUTCOME:
 *
 *  · a success keeps its HEAD — the first lines are the content, and the tail of
 *    a directory listing or a diff is arbitrary.
 *  · a failure keeps its TAIL — a stack trace, a compiler diagnostic or a
 *    PowerShell exception states its reason at the END, after a generic preamble.
 *    Keeping the head meant the message sat behind `⋯ 12 more · ctrl+o expand`,
 *    one keystroke away from anyone who knew to press it.
 *
 * A failure with no text draws a line saying so: `✗ err` over nothing is a
 * failure the reader cannot act on.
 */
export function toolDrawLines(b: {
  status: 'run' | 'done' | 'err'
  output?: string
  expanded?: boolean
}): ToolOutput & { where: OutputEnd } {
  const where: OutputEnd = b.status === 'err' ? 'tail' : 'head'
  const cap = b.expanded ? Number.MAX_SAFE_INTEGER : TOOL_OUTPUT_LINES
  // A shell result arrives as a JSON envelope; drawing it raw is how a failure
  // became a horizontal scroll of `"stderr": "…\n…"`.
  const env = parseShellEnvelope(b.output)
  if (env) {
    if (b.expanded) return { ...envelopeAll(env), where }
    return { ...envelopeLines(env, b.status, cap), where }
  }
  const out = toolOutputLines(b.output, cap, where)
  if (out.lines.length > 0) return { ...out, where }
  if (b.status === 'err') return { lines: [NO_MESSAGE], hidden: 0, where }
  return { ...out, where }
}

/** Shown when a tool failed and said nothing about why. */
export const NO_MESSAGE = '(failed with no message)'

/** The JSON envelope `shell::exec` returns, when this output is one. */
interface ShellEnvelope {
  exitCode: number | null
  timedOut: boolean
  truncated: boolean
  stdout: string
  stderr: string
  hint?: string
}

/**
 * Recognise the shell envelope — and NOTHING else.
 *
 * Every field must be present with the right type: a tool that happens to print
 * JSON must be drawn as what it printed, not reinterpreted as a shell result.
 */
function parseShellEnvelope(output: string | undefined): ShellEnvelope | null {
  if (!output || !output.trimStart().startsWith('{')) return null
  let raw: unknown
  try {
    raw = JSON.parse(output)
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  if (!('exitCode' in o) || !('stdout' in o) || !('stderr' in o)) return null
  if (typeof o.stdout !== 'string' || typeof o.stderr !== 'string') return null
  return {
    exitCode: typeof o.exitCode === 'number' ? o.exitCode : null,
    timedOut: o.timedOut === true,
    truncated: o.truncated === true,
    stdout: o.stdout,
    stderr: o.stderr,
    ...(typeof o.hint === 'string' ? { hint: o.hint } : {}),
  }
}

/** A stream as its non-empty lines. */
function streamLines(s: string): string[] {
  return s.split('\n').filter((l) => l.trim() !== '')
}

const exitLine = (e: ShellEnvelope): string => {
  const flags = [e.timedOut ? 'timed out' : null, e.truncated ? 'output truncated' : null].filter(
    Boolean,
  )
  return `exit ${e.exitCode ?? '?'}${flags.length > 0 ? ` · ${flags.join(' · ')}` : ''}`
}

/** Everything, in the order a reader wants it. */
function envelopeAll(e: ShellEnvelope): ToolOutput {
  const body = e.timedOut || e.exitCode !== 0 ? [e.stderr, e.stdout] : [e.stdout, e.stderr]
  return {
    lines: [exitLine(e), ...(e.hint ? [e.hint] : []), ...body.flatMap(streamLines)],
    hidden: 0,
  }
}

/**
 * The envelope, bounded — with the stream that matters drawn FIRST.
 *
 * A failed command's reason is in `stderr`, and it is usually its LAST lines (a
 * stack trace, an exception summary). A successful one is described by `stdout`'s
 * first lines. Drawing the raw envelope put a whole `stdout` between the reader and
 * the error, and its escaped newlines turned the message into one horizontal line
 * the pane truncated.
 */
function envelopeLines(e: ShellEnvelope, status: 'run' | 'done' | 'err', cap: number): ToolOutput {
  const [first, second] =
    status === 'err'
      ? [streamLines(e.stderr), streamLines(e.stdout)]
      : [streamLines(e.stdout), streamLines(e.stderr)]
  // The primary stream gets the budget; the other gets what is left, so a chatty
  // stdout can never crowd out the error.
  const firstKeep = first.slice(Math.max(0, first.length - cap))
  const room = Math.max(0, cap - firstKeep.length)
  const secondKeep = second.slice(0, room)
  const hidden = first.length - firstKeep.length + (second.length - secondKeep.length)
  return {
    lines: [exitLine(e), ...(e.hint ? [e.hint] : []), ...firstKeep, ...secondKeep],
    hidden,
  }
}

/**
 * Bound the output to the visible cap, keeping `where` says which end.
 *
 * Tool output reaches 32 KB (`DEFAULT_MAX_OUTPUT`), so one `Get-ChildItem
 * -Recurse` would otherwise push the whole conversation off the frame. Trailing
 * blank lines are dropped first: they cost a row and carry nothing, and counting
 * them as "hidden" would overstate what the reader is missing.
 */
export function toolOutputLines(
  output: string | undefined,
  cap = TOOL_OUTPUT_LINES,
  where: OutputEnd = 'head',
): ToolOutput {
  if (!output) return { lines: [], hidden: 0 }
  const all = output.split('\n')
  // Drop trailing blanks only — interior blanks separate real content.
  let end = all.length
  while (end > 0 && all[end - 1]!.trim() === '') end -= 1
  const body = all.slice(0, end)
  if (where === 'tail') {
    return {
      lines: body.slice(Math.max(0, body.length - cap)),
      hidden: Math.max(0, body.length - cap),
    }
  }
  return {
    lines: body.slice(0, cap),
    hidden: Math.max(0, body.length - cap),
  }
}
