/**
 * Markdown structure → annotated terminal lines.
 *
 * `normalizeMarkdown` flattens every marker into plain prose, which is why a
 * reply reads as one grey block: headings, quotes, dividers and list bullets all
 * disappear. This module keeps the STRUCTURE and turns it into renderable units
 * (a coloured prefix + coloured segments), so the same source text can be drawn
 * with hierarchy while remaining plain text all the way down.
 *
 * It is the single source for BOTH the renderer and the row budget
 * (`blockLines`), so the two can never disagree about how many rows a line takes:
 * a prefix is part of the line, therefore part of its width.
 *
 * Syntaxes understood are ones a model already writes — no new dialect:
 *   `> [!IMPORTANT]` (GitHub callouts), `---`, `#`/`##`/`###`, `- item`,
 *   `1. item`, `label: value` runs, `**highlight**`, `` `code` ``.
 */
import { normalizeMarkdown } from '../lib/normalize-markdown.js'
import { strWidth } from '../lib/ea-width.js'
import { highlight } from './syntax.js'
import { STREAM_LEADING, type Leading } from './leading.js'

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

export interface MdLine {
  /** Drawn before the segments and counted in the line's width. */
  prefix: string
  prefixTone: Tone
  segs: Seg[]
  /**
   * No blank row may follow this line. Set inside a callout, where a gap would
   * tear the box's left rail away from its top/bottom rules.
   */
  tight?: boolean
}

/** Callout kinds → label + tone (GitHub's five alerts). */
const CALLOUT: Record<string, { label: string; tone: Tone }> = {
  IMPORTANT: { label: '重要', tone: 'accent' },
  WARNING: { label: '注意', tone: 'warn' },
  CAUTION: { label: '警告', tone: 'danger' },
  TIP: { label: '提示', tone: 'ok' },
  NOTE: { label: '说明', tone: 'note' },
}

const RULE_RE = /^\s*([-*_])\1{2,}\s*$/
const HEADING_RE = /^(#{1,3})\s+(.*?)\s*#*\s*$/
const UL_RE = /^\s*[-*+]\s+(.*)$/
const OL_RE = /^\s*(\d{1,3})[.)]\s+(.*)$/
const CALLOUT_RE = /^\s*>\s*\[!(\w+)\]\s*(.*)$/
const QUOTE_RE = /^\s*>\s?(.*)$/
const KV_RE = /^([^\s：:][^：:]{0,11})[：:]\s*(.+)$/
/**
 * A code-fence line: ``` with an optional info string (the language tag).
 * Matched on the TRIMMED line, so an indented fence still opens a block.
 */
const FENCE_RE = /^```\s*(\S*)\s*$/

/** Inline parse: `**hl**` and `` `code` `` become their own segments. */
function parseInline(raw: string): Seg[] {
  const segs: Seg[] = []
  const re = /\*\*([^*]+)\*\*|`([^`]+)`/g
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(raw)) !== null) {
    if (m.index > last) {
      const t = normalizeMarkdown(raw.slice(last, m.index))
      if (t) segs.push({ text: t, tone: 'text' })
    }
    const inner = normalizeMarkdown(m[1] ?? m[2] ?? '')
    if (inner) segs.push({ text: inner, tone: m[1] !== undefined ? 'hl' : 'code' })
    last = re.lastIndex
  }
  if (last < raw.length) {
    const t = normalizeMarkdown(raw.slice(last))
    if (t) segs.push({ text: t, tone: 'text' })
  }
  return segs.length ? segs : [{ text: '', tone: 'text' }]
}

function ruleLine(width?: number): MdLine {
  // Fill the body width, capped so a very wide terminal does not draw a line
  // that reads as a second frame.
  const n = Math.max(8, Math.min(width ?? 40, 64))
  return { prefix: '', prefixTone: 'rule', segs: [{ text: '─'.repeat(n), tone: 'rule' }] }
}

/**
 * Annotate a normalised markdown string. `width` is the body width available to
 * one line (used to size dividers and, at leading 2, to split wrapped rows);
 * pass undefined when unknown — leading 2 then degrades to the logical-line
 * policy, because rows cannot be split without knowing where they fold.
 */
export function annotate(
  text: string,
  width?: number,
  leading: Leading = STREAM_LEADING,
): MdLine[] {
  const out: MdLine[] = []
  const lines = text.split('\n')
  let i = 0
  while (i < lines.length) {
    const raw = lines[i]!
    const trimmed = raw.trim()

    // ── code fence: everything up to the closing ``` is CODE, not markdown ──
    // This branch must come FIRST. Inside a fence a `#` is a comment, not an h1,
    // and an over-eager inline-code repair must not rewrite a template literal —
    // so no markdown rule may see these lines, and normalizeMarkdown is bypassed
    // entirely. The fence lines themselves stay dim: they mark the block's edge
    // without competing with the code for attention.
    const fence = trimmed.match(FENCE_RE)
    if (fence) {
      const lang = fence[1] ?? ''
      out.push({ prefix: '', prefixTone: 'dim', segs: [{ text: trimmed, tone: 'dim' }] })
      let j = i + 1
      while (j < lines.length && !FENCE_RE.test(lines[j]!.trim())) {
        // Tone the raw source line — never a normalized one. An empty source
        // line still yields a segment so the row keeps its height.
        out.push({ prefix: '', prefixTone: 'text', segs: highlight(lines[j]!, lang) })
        j += 1
      }
      if (j < lines.length) {
        out.push({ prefix: '', prefixTone: 'dim', segs: [{ text: lines[j]!.trim(), tone: 'dim' }] })
        j += 1
      }
      i = j
      continue
    }

    // ── callout: `> [!KIND]` plus the `>` lines that follow ──
    const c = trimmed.match(CALLOUT_RE)
    if (c) {
      const kind = CALLOUT[c[1]!.toUpperCase()] ?? CALLOUT.NOTE!
      const body: string[] = []
      if (c[2]!.trim()) body.push(c[2]!.trim())
      let j = i + 1
      while (j < lines.length) {
        const q = lines[j]!.match(QUOTE_RE)
        if (!q) break
        if (q[1]!.trim()) body.push(q[1]!.trim())
        j += 1
      }
      const bar = Math.max(12, Math.min(width ?? 40, 56))
      const title = `┏━ ${kind.label} `
      out.push({
        prefix: '',
        prefixTone: kind.tone,
        // `tight` throughout the box: a leading gap between its rules would
        // break the rail apart instead of airing the text.
        tight: true,
        segs: [
          { text: title + '─'.repeat(Math.max(0, bar - kind.label.length - 4)), tone: kind.tone },
        ],
      })
      for (const b of body) {
        out.push({ prefix: '┃ ', prefixTone: kind.tone, tight: true, segs: parseInline(b) })
      }
      out.push({
        prefix: '',
        prefixTone: kind.tone,
        segs: [{ text: '┗' + '─'.repeat(bar - 1), tone: kind.tone }],
      })
      i = j
      continue
    }

    // ── divider ──
    if (RULE_RE.test(trimmed)) {
      out.push(ruleLine(width))
      i += 1
      continue
    }

    // ── heading ──
    const h = trimmed.match(HEADING_RE)
    if (h) {
      const level = h[1]!.length
      const bar = level === 1 ? '┃ ' : level === 2 ? '│ ' : ''
      out.push({
        prefix: bar,
        prefixTone: level === 1 ? 'accent' : 'dim',
        segs: [{ text: normalizeMarkdown(h[2]!), tone: 'heading' }],
      })
      i += 1
      continue
    }

    // ── key/value run: 2+ consecutive `label: value` lines, aligned ──
    const kv: { k: string; v: string }[] = []
    {
      let j = i
      while (j < lines.length) {
        const t = lines[j]!.trim()
        if (!t) break
        if (UL_RE.test(t) || OL_RE.test(t) || HEADING_RE.test(t) || RULE_RE.test(t)) break
        const m = t.match(KV_RE)
        if (!m) break
        if (/^https?/i.test(m[2]!)) break
        kv.push({ k: m[1]!.trim(), v: m[2]!.trim() })
        j += 1
      }
      if (kv.length >= 2) {
        const w = Math.max(...kv.map((p) => p.k.length))
        for (const p of kv) {
          out.push({
            prefix: p.k.padEnd(w + 1),
            prefixTone: 'dim',
            segs: parseInline(p.v).map((s) => ({
              ...s,
              tone: s.tone === 'text' ? 'value' : s.tone,
            })),
          })
        }
        i = j
        continue
      }
    }

    // ── lists ──
    const ul = trimmed.match(UL_RE)
    if (ul) {
      out.push({ prefix: '- ', prefixTone: 'dim', segs: parseInline(ul[1]!) })
      i += 1
      continue
    }
    const ol = trimmed.match(OL_RE)
    if (ol) {
      out.push({ prefix: `${ol[1]}. `, prefixTone: 'dim', segs: parseInline(ol[2]!) })
      i += 1
      continue
    }

    // ── bare quote (no alert marker) → dim, keeps the `>` meaning ──
    const quote = trimmed.match(QUOTE_RE)
    if (quote !== null && trimmed.startsWith('>')) {
      out.push({
        prefix: '│ ',
        prefixTone: 'dim',
        segs: parseInline(quote[1]!).map((s) => ({
          ...s,
          tone: s.tone === 'text' ? 'dim' : s.tone,
        })),
      })
      i += 1
      continue
    }

    // ── ordinary line ──
    if (!trimmed) {
      out.push({ prefix: '', prefixTone: 'text', segs: [{ text: '', tone: 'text' }] })
      i += 1
      continue
    }
    out.push({ prefix: '', prefixTone: 'text', segs: parseInline(raw) })
    i += 1
  }
  return withLeading(out, leading, width)
}

// ── leading ───────────────────────────────────────────────────────────────────

/** A blank row: charged as one row, drawn as one empty line. */
const BLANK: MdLine = { prefix: '', prefixTone: 'text', segs: [{ text: '', tone: 'text' }] }

/**
 * Apply the body leading. Source blank lines are dropped first and the gaps are
 * re-derived uniformly, so a reply that already separated its paragraphs cannot
 * end up double-gapped.
 */
function withLeading(lines: MdLine[], leading: Leading, width?: number): MdLine[] {
  if (leading === 1) return lines
  const rows: MdLine[] = []
  for (const l of lines) {
    if (!lineWidthText(l).trim()) continue
    // 2 = air between WRAPPED rows too, which means owning the fold: each
    // rendered row must be its own line, so the gap can go between them.
    if (leading === 2 && width !== undefined && width > 8) rows.push(...splitLine(l, width))
    else rows.push(l)
  }
  const out: MdLine[] = []
  rows.forEach((r, i) => {
    out.push(r)
    if (i < rows.length - 1 && r.tight !== true) out.push(BLANK)
  })
  return out
}

interface Tok {
  text: string
  tone: Tone
}

/** Break units: word runs stay whole, wide/space chars break anywhere. */
function tokenize(s: string): string[] {
  const out: string[] = []
  let buf = ''
  const flush = () => {
    if (buf) {
      out.push(buf)
      buf = ''
    }
  }
  for (const ch of s) {
    if (strWidth(ch) === 0) {
      buf += ch // combining marks ride with the character before them
      continue
    }
    if (ch === ' ' || ch === '\t') {
      flush()
      out.push(' ')
      continue
    }
    if (strWidth(ch) >= 2) {
      flush()
      out.push(ch)
      continue
    }
    buf += ch
  }
  flush()
  return out
}

function toTokens(runs: Seg[]): Tok[] {
  const out: Tok[] = []
  for (const r of runs) for (const t of tokenize(r.text)) out.push({ text: t, tone: r.tone })
  return out
}

function toSegs(toks: Tok[]): Seg[] {
  const out: Seg[] = []
  for (const t of toks) {
    const last = out[out.length - 1]
    if (last && last.tone === t.tone) last.text += t.text
    else out.push({ text: t.text, tone: t.tone })
  }
  return out.length ? out : [{ text: '', tone: 'text' }]
}

/** Greedy word wrap over tokens: as much as fits, never splitting a word. */
function takeTokens(toks: Tok[], width: number): [Tok[], Tok[]] {
  const head: Tok[] = []
  let used = 0
  let i = 0
  for (; i < toks.length; i++) {
    const t = toks[i]!
    if (t.text === ' ' && used === 0) continue // no leading space on a row
    const w = strWidth(t.text)
    if (used > 0 && used + w > width) break
    if (w > width) {
      // A single unit wider than a whole row: hard-split it by character.
      let acc = ''
      let accW = 0
      for (const ch of t.text) {
        const cw = strWidth(ch)
        if (used + accW + cw > width && used + accW > 0) break
        acc += ch
        accW += cw
      }
      const rest = t.text.slice(acc.length)
      return [
        acc ? [...head, { text: acc, tone: t.tone }] : head,
        rest ? [{ text: rest, tone: t.tone }, ...toks.slice(i + 1)] : toks.slice(i + 1),
      ]
    }
    head.push(t)
    used += w
  }
  return [head, toks.slice(i)]
}

/**
 * Split one annotated line into the visual rows it renders as, charging the
 * annotate prefix to the first row only (continuation rows carry the rail
 * indent, which `BODY_CHROME_COLS` already accounts for). Text is never lost:
 * the rows rejoin to exactly the original segments.
 */
function splitLine(l: MdLine, width: number): MdLine[] {
  const rows: MdLine[] = []
  let rest = toTokens(l.segs)
  let avail = Math.max(4, width - strWidth(l.prefix))
  let prefix = l.prefix
  while (rest.length) {
    const [head, tail] = takeTokens(rest, avail)
    rows.push({ prefix, prefixTone: l.prefixTone, segs: toSegs(head), tight: l.tight })
    // Guard against a non-progressing loop on the CHARACTER count, not the token
    // count: hard-splitting one over-wide token leaves the token count unchanged.
    if (chars(tail) >= chars(rest)) break
    prefix = ''
    avail = Math.max(4, width)
    rest = tail
  }
  return rows.length ? rows : [l]
}

function chars(toks: Tok[]): number {
  let n = 0
  for (const t of toks) n += t.text.length
  return n
}

/** Flat text of one annotated line — what the row budget measures. */
export function lineWidthText(l: MdLine): string {
  return l.prefix + l.segs.map((s) => s.text).join('')
}

/** Drop whole lines from the head/tail (visual-row clipping, logical-line unit). */
export function clipLines(lines: MdLine[], top: number, bottom: number): MdLine[] {
  const start = Math.min(top, lines.length)
  const end = Math.max(start, Math.min(lines.length, lines.length - bottom))
  return lines.slice(start, end)
}
