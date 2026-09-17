/**
 * Turn a shell command's raw output into text a human and a model can both read.
 *
 * The wire form is described in `test/shell-output.test.ts` — in short, a failing
 * pwsh command returns its error as a `#< CLIXML` document with ANSI turned into
 * `_x001B_` and newlines into `_x000D__x000A_`. Nobody wants to read that: not the
 * user (who concludes there is no error message) and not the model (which pays
 * tokens for escape noise and may miss the sentence that says what went wrong).
 *
 * Pure functions, no process involved, so the decoding is testable against a real
 * captured error stream rather than a hand-made approximation.
 */

/** PowerShell escapes any non-printable char as `_xHHHH_` (and `_xHHHH_` itself). */
const X_ESCAPE = /_x([0-9A-Fa-f]{4})_/g

/** SGR/CSI sequences: what a colour-capable native tool writes when it thinks it has a terminal. */
// eslint-disable-next-line no-control-regex -- an escape sequence IS a control character
const ANSI = /\[[0-9;?]*[ -/]*[@-~]/g

/** One `<S S="…">text</S>` element of a CLIXML document. */
const CLIXML_ELEMENT = /<S(?:\s[^>]*)?>([\s\S]*?)<\/S>/g

/**
 * Unwrap PowerShell's serialized error stream.
 *
 * Only the `<S>` element texts are wanted: the envelope (`#< CLIXML`, `<Objs>`,
 * namespaces) is transport detail, and each element is one logical line of the
 * error that was printed.
 */
function unwrapClixml(text: string): string {
  if (!text.includes('#< CLIXML') && !text.includes('<Objs')) return text
  const lines: string[] = []
  for (const m of text.matchAll(CLIXML_ELEMENT)) lines.push(m[1] ?? '')
  // A CLIXML document with no elements is still CLIXML: report nothing rather
  // than the envelope.
  return lines.length > 0 ? lines.join('\n') : ''
}

/** Escapes → real characters, ANSI → gone, CRLF → LF, trailing blanks dropped. */
export function decodeShellOutput(raw: string): string {
  if (!raw) return ''
  let s = unwrapClixml(raw)
  s = s.replace(X_ESCAPE, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
  s = s.replace(ANSI, '')
  s = s.replace(/\r\n?/g, '\n')
  return s
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''))
    .filter((l, i, all) => l !== '' || (i > 0 && i < all.length - 1 && all[i + 1] !== ''))
    .join('\n')
    .trim()
}

/**
 * Bound `text` to `cap` characters, keeping BOTH ends.
 *
 * Keeping only the head is how a long failure lost its conclusion: a stack trace,
 * a compiler diagnostic and a pwsh exception all state the reason in their LAST
 * lines, so a head-only cut preserves the preamble and drops the message. The
 * marker is part of the budget, and it says how much is missing — a silent cut
 * reads as the whole output.
 */
export function capHeadTail(text: string, cap: number): { text: string; cut: boolean } {
  if (text.length <= cap) return { text, cut: false }
  const marker = (dropped: number) => `\n… [${dropped} chars truncated] …\n`
  // Reserve room for the marker at its worst (7 digits of length is plenty).
  const budget = Math.max(0, cap - marker(9_999_999).length)
  const head = Math.ceil(budget * 0.6)
  const tail = budget - head
  const dropped = text.length - budget
  const out =
    text.slice(0, head) + marker(dropped) + (tail > 0 ? text.slice(text.length - tail) : '')
  return { text: out, cut: true }
}
