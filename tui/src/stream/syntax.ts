/**
 * Syntax highlighting for one line of fenced code.
 *
 * The scanner is deliberately shallow: it walks the line once, and every
 * character lands in exactly one toned segment. Recognised are keywords, names,
 * string literals (quotes included), numbers, and comments-to-end-of-line. Every
 * other character — brackets, operators, arrows, whitespace — is `text`, i.e.
 * the body ink. Punctuation is the code's skeleton; colouring it makes the block
 * read as louder than it is.
 *
 * Why not a real parser: a terminal line is ~100 columns and the reader skims.
 * Chasing nested template literals or multi-line raw strings buys accuracy
 * nobody can see, and every extra rule is a chance to mangle the text it is
 * meant to decorate. An unknown language is left entirely alone — plain is
 * better than wrong.
 *
 * The invariant, pinned in the tests: the concatenated segment text is ALWAYS
 * exactly the input line. `annotate()` output is both the render source and the
 * row budget, so a scanner that drops or adds a character mis-sizes the frame.
 */
import { KEYWORDS, LINE_COMMENT, QUOTES, canonicalLang } from './syntax-keywords.js'

export type Tone =
  /** Normal prose. */
  | 'text'
  /** Secondary text: prefixes, labels. */
  | 'dim'
  /** Inline emphasis — drawn as a reversed (background) block. */
  | 'hl'
  /** Inline code. */
  | 'code'
  /** A heading's text. */
  | 'heading'
  /** A heading's left bar / a callout's rail. */
  | 'accent'
  /** A callout title, toned per kind. */
  | 'note'
  | 'warn'
  | 'danger'
  | 'ok'
  /** A divider line. */
  | 'rule'
  /** A key/value summary value. */
  | 'value'
  /** A language keyword inside a fence (`import`, `def`, `fn`). */
  | 'kw'
  /** A name inside a fence — module, function, class, variable. */
  | 'name'
  /** A string literal inside a fence, quotes included. */
  | 'str'
  /** A numeric literal inside a fence. */
  | 'num'
  /** A comment inside a fence, to the end of its line. */
  | 'comment'
  /** A command-line switch (`-NoProfile`, `--json`) on a tool row. */
  | 'flag'
  /** A tool's returned output — readable, but secondary to the answer. */
  | 'out'

export interface Seg {
  text: string
  tone: Tone
}

/** Is this fence tag a language the highlighter speaks? */
export function isHighlighted(tag: string): boolean {
  return canonicalLang(tag) !== undefined
}

/** Characters that may appear in an identifier, per language family. */
const IDENT_START = /[A-Za-z_$@]/
const IDENT_REST = /[A-Za-z0-9_$]/

/** A number literal: digits, one optional fraction, one optional exponent. */
const NUMBER_RE = /^(?:0[xX][0-9a-fA-F_]+|\d[\d_]*(?:\.[\d_]*)?(?:[eE][+-]?\d+)?)/

/**
 * A run of plain characters (punctuation, operators, whitespace), ending where
 * the next token begins: a quote, a comment introducer, an identifier, or a
 * digit. `i` is already known to be none of those, so the run has ≥1 char.
 */
function plainRun(line: string, from: number, quoteChars: Set<string>, comment: string): string {
  let i = from
  while (i < line.length) {
    const ch = line[i]!
    if (quoteChars.has(ch) || IDENT_START.test(ch) || /\d/.test(ch)) break
    if (comment && line.startsWith(comment, i)) break
    i += 1
  }
  return line.slice(from, i)
}

export function highlight(line: string, tag: string): Seg[] {
  const lang = canonicalLang(tag)
  // Unknown language (or no tag): one plain segment, untouched.
  if (lang === undefined) return [{ text: line, tone: 'text' }]
  if (!line) return [{ text: '', tone: 'text' }]

  const kws = KEYWORDS[lang] ?? new Set<string>()
  const comment = LINE_COMMENT[lang] ?? ''
  const quotes = QUOTES[lang] ?? ['"']
  const quoteSet = new Set(quotes)

  const out: Seg[] = []
  const push = (text: string, tone: Seg['tone']) => {
    if (text) out.push({ text, tone })
  }

  let i = 0
  while (i < line.length) {
    // ── comment: takes the rest of the line ──
    if (comment && line.startsWith(comment, i)) {
      push(line.slice(i), 'comment')
      break
    }

    const ch = line[i]!

    // ── string: from the opening quote to its closing twin ──
    if (quoteSet.has(ch)) {
      let j = i + 1
      while (j < line.length) {
        if (line[j] === '\\') {
          j += 2 // an escape consumes the next character, whatever it is
          continue
        }
        if (line[j] === ch) break
        j += 1
      }
      // Unterminated (the closing quote is on a later line): take the rest, so
      // the tone still covers what is visibly a string.
      const end = j < line.length ? j + 1 : line.length
      push(line.slice(i, end), 'str')
      i = end
      continue
    }

    // ── identifier: a keyword, or a name ──
    if (IDENT_START.test(ch)) {
      let j = i + 1
      while (j < line.length && IDENT_REST.test(line[j]!)) j += 1
      const word = line.slice(i, j)
      push(word, kws.has(word) ? 'kw' : 'name')
      i = j
      continue
    }

    // ── number ──
    if (/\d/.test(ch)) {
      const m = NUMBER_RE.exec(line.slice(i))
      // A number directly followed by an identifier character is part of a name
      // (`utf8`, `sha256`) — leave it to the name branch on the next pass.
      const after = line[i + (m?.[0].length ?? 0)] ?? ''
      if (m && !IDENT_REST.test(after)) {
        push(m[0], 'num')
        i += m[0].length
        continue
      }
    }

    // ── plain: punctuation, operators, whitespace ──
    const run = plainRun(line, i, quoteSet, comment)
    // `i` was established to be a non-identifier, non-digit, non-quote,
    // non-comment character, so the run always advances at least one char.
    push(run, 'text')
    i += run.length
  }

  return out.length ? out : [{ text: line, tone: 'text' }]
}
