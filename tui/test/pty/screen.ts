/**
 * A terminal SCREEN for the PTY tests — the bytes a program writes, replayed
 * through the subset of VT that Ink emits, read back as a grid.
 *
 * Raw output cannot be read as text. Ink redraws with cursor moves, partial
 * clears and erase-characters, so joining the bytes shows every intermediate
 * frame at once: a "welcome panel" that reads once turned out to be an artifact
 * of reading the stream instead of the screen. Every assertion in this suite is
 * therefore made against the grid, never against the byte stream.
 *
 * This is deliberately self-contained rather than shared with `tools/pdb`. That
 * directory is a non-workspace debugging tool, not part of the program, and a
 * test suite that cannot run once someone deletes a scratch tool is not a test
 * suite. The logic here is a port of the proven emulator in
 * `tools/pdb/vt-smoke.mjs`; when a VT bug is fixed in one, fix the other.
 *
 * KNOWN LIMIT — the grid is evidence, but not the last word. A row interleaving
 * narrow ASCII with wide CJK under Ink's DIFF escapes can come back with a
 * fragment displaced, because this implements the VT Ink emits rather than all
 * of it. When such a row is the thing under review, confirm it against the raw
 * stream or measure the component at a pinned width. A wrong grid once read as
 * "the app clipped text" it had in fact rendered in full.
 */

/**
 * East Asian Wide / Fullwidth code points occupy TWO cells.
 *
 * Without this the grid was one cell per CHARACTER, so every Chinese row was
 * drawn N cells too short (N = its wide-glyph count) and the app looked as if it
 * had clipped text it had in fact rendered in full: `● shell::exec …` read back
 * as `●shell::exe …`. That is a bug in the measuring tool, not in the program
 * being measured — and since this suite exists to check a Chinese-language TUI,
 * it made the checks blind to the very rows under review.
 *
 * Ambiguous-width glyphs (● ▤ ◉, box drawing ─ │ ╭) are deliberately NOT here:
 * they measure 1 in the Western locale these terminals run in, which is why the
 * frames line up.
 */
export function isWide(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3041 && cp <= 0x33ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xa000 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  )
}

const S_TEXT = 0
const S_ESC = 1
const S_CSI = 2
const S_OSC = 3
const ESC = 0x1b
const BEL = 0x07
const NUL = 0x00
const LF = 0x0a
const CR = 0x0d

/** Synchronized update: mode 2026 — Ink's per-frame atomicity bracket. */
const SYNC_START = '\x1b[?2026h'
const SYNC_END = '\x1b[?2026l'

/** Per-cell markers, so `text()` can undo the wide-glyph spacer cells. */
const M_NONE = 0
/** This cell holds a wide glyph. */
const M_WIDE = 1
/** This cell is the second half of a wide glyph — a spacer, not a character. */
const M_SPACER = 2

export class Screen {
  /** Not readonly: `resize` re-shapes the grid, and the bounds must move with it. */
  cols: number
  rows: number

  private cells: string[][]
  private marks: number[][]
  private cx = 0
  private cy = 0
  private saved = { x: 0, y: 0 }
  /** Bytes / printed cells / CSI sequences seen — the diagnostic surface. */
  readonly seen = { bytes: 0, puts: 0, csi: 0 }

  private state = S_TEXT
  private body = ''
  /** Inside a synchronized-update block: output is held until it closes. */
  private syncing = false
  private pending = ''

  constructor(cols: number, rows: number) {
    this.cols = cols
    this.rows = rows
    this.cells = blank(cols, rows)
    this.marks = zeroMarks(cols, rows)
  }

  /**
   * Feed a chunk of program output. Partial sequences carry across calls.
   *
   * SYNCHRONIZED UPDATE (`ESC[?2026h` … `ESC[?2026l`) is honoured, and that is
   * load-bearing rather than cosmetic. Ink brackets every frame with it so a
   * terminal never shows a half-drawn repaint; a snapshot taken between the
   * erase pass and the rewrite would otherwise read as rows from two different
   * frames merged together — which looks exactly like an app that overwrote its
   * own text, and is how a "the welcome card is corrupted" reading was chased
   * for a while when the program was in fact drawing a clean frame the whole
   * time. Holding the bytes until the block closes makes every read frame-atomic.
   */
  feed(buf: string): void {
    this.seen.bytes += buf.length
    if (this.syncing) {
      const end = buf.indexOf(SYNC_END)
      if (end < 0) {
        this.pending += buf
        return
      }
      this.pending += buf.slice(0, end)
      this.syncing = false
      const held = this.pending
      this.pending = ''
      this.feedBytes(held)
      this.feed(buf.slice(end + SYNC_END.length))
      return
    }
    const start = buf.indexOf(SYNC_START)
    if (start < 0) {
      this.feedBytes(buf)
      return
    }
    this.feedBytes(buf.slice(0, start))
    this.syncing = true
    this.feed(buf.slice(start + SYNC_START.length))
  }

  private feedBytes(buf: string): void {
    for (const ch of buf) {
      const code = ch.charCodeAt(0)
      if (this.state === S_TEXT) {
        if (code === ESC) {
          this.state = S_ESC
          continue
        }
        if (code === BEL || code === NUL) continue
        this.put(code === LF ? '\n' : code === CR ? '\r' : ch)
        continue
      }
      if (this.state === S_ESC) {
        if (ch === '[') {
          this.state = S_CSI
          this.body = ''
          continue
        }
        // OSC (`ESC ]`) runs to BEL or ST; anything else is a 2-char escape.
        this.state = ch === ']' ? S_OSC : S_TEXT
        continue
      }
      if (this.state === S_OSC) {
        if (code === BEL) this.state = S_TEXT
        continue
      }
      // CSI: parameters, then a final byte in [@-~].
      if (ch >= '@' && ch <= '~') {
        this.seen.csi++
        this.csi(this.body.replace(/^[?<>!=]/, ''), ch)
        this.state = S_TEXT
        this.body = ''
        continue
      }
      this.body += ch
      // A malformed/huge sequence must not swallow the rest of the stream.
      if (this.body.length > 64) {
        this.state = S_TEXT
        this.body = ''
      }
    }
  }

  private put(ch: string): void {
    if (ch === '\n') {
      this.cy = Math.min(this.cy + 1, this.rows - 1)
      return
    }
    if (ch === '\r') {
      this.cx = 0
      return
    }
    const wide = isWide(ch.codePointAt(0) ?? 0)
    if (this.cx >= this.cols) {
      this.cx = 0
      this.cy = Math.min(this.cy + 1, this.rows - 1)
    }
    this.cells[this.cy][this.cx] = ch
    this.marks[this.cy][this.cx] = wide ? M_WIDE : M_NONE
    // The second cell is a spacer so the printed row keeps its column alignment.
    if (wide && this.cx + 1 < this.cols) {
      this.cells[this.cy][this.cx + 1] = ' '
      this.marks[this.cy][this.cx + 1] = M_SPACER
    }
    this.cx += wide ? 2 : 1
    this.seen.puts++
  }

  /** Apply one CSI sequence. Only the subset Ink emits is implemented. */
  private csi(params: string, final: string): void {
    const n = params === '' ? [] : params.split(';').map((s) => (s === '' ? 0 : Number(s)))
    const p0 = n[0] ?? 0
    switch (final) {
      case 'H':
      case 'f': {
        this.cy = Math.max(0, Math.min((n[0] ?? 1) - 1, this.rows - 1))
        this.cx = Math.max(0, Math.min((n[1] ?? 1) - 1, this.cols - 1))
        break
      }
      case 'A':
        this.cy = Math.max(0, this.cy - (p0 || 1))
        break
      case 'B':
        this.cy = Math.min(this.rows - 1, this.cy + (p0 || 1))
        break
      case 'C':
        this.cx = Math.min(this.cols - 1, this.cx + (p0 || 1))
        break
      case 'D':
        this.cx = Math.max(0, this.cx - (p0 || 1))
        break
      case 'G':
        this.cx = Math.max(0, Math.min((p0 || 1) - 1, this.cols - 1))
        break
      case 'd':
        this.cy = Math.max(0, Math.min((p0 || 1) - 1, this.rows - 1))
        break
      case 'J': {
        // 0 = cursor→end, 1 = start→cursor, 2 = whole screen, 3 = scrollback
        if (p0 === 2 || p0 === 3) {
          this.clearAll()
        } else if (p0 === 0) {
          this.eraseRow(this.cy, this.cx, this.cols)
          for (let y = this.cy + 1; y < this.rows; y++) this.clearAllRow(y)
        } else if (p0 === 1) {
          for (let y = 0; y < this.cy; y++) this.clearAllRow(y)
          this.eraseRow(this.cy, 0, this.cx + 1)
        }
        break
      }
      case 'K': {
        if (p0 === 0) this.eraseRow(this.cy, this.cx, this.cols)
        else if (p0 === 1) this.eraseRow(this.cy, 0, this.cx + 1)
        else if (p0 === 2) this.clearAllRow(this.cy)
        break
      }
      case 'X': {
        // Erase `n` characters from the cursor WITHOUT moving it (ECH). Ink emits
        // this hundreds of times per frame to blank the gap before a right-aligned
        // cell, so ignoring it is not cosmetic: text from the previous frame stays
        // on the grid and you read a screen that never existed.
        this.eraseRow(this.cy, this.cx, Math.min(this.cx + (p0 || 1), this.cols))
        break
      }
      case 's':
        this.saved = { x: this.cx, y: this.cy }
        break
      case 'u':
        this.cx = this.saved.x
        this.cy = this.saved.y
        break
      case 'h':
      case 'l':
      case 'm':
      case 'r':
        break // modes / SGR colour / scroll region: no bearing on the text grid
      default:
        break
    }
  }

  private clearAllRow(y: number): void {
    this.cells[y].fill(' ')
    this.marks[y].fill(M_NONE)
  }

  private clearAll(): void {
    for (let y = 0; y < this.rows; y++) this.clearAllRow(y)
  }

  private eraseRow(y: number, from: number, to: number): void {
    for (let x = Math.max(0, from); x < to; x++) {
      this.cells[y][x] = ' '
      this.marks[y][x] = M_NONE
    }
  }

  /** Resize to a NEW screen, keeping nothing. The program repaints on SIGWINCH. */
  resize(cols: number, rows: number): void {
    // The bounds move WITH the grid. Leaving `rows` at the old value while the
    // cells shrink made `clearAll` iterate past the end — an out-of-range `fill`
    // thrown from inside a stream callback, i.e. a crash in the measuring tool
    // that reads as a crash in the program.
    this.cols = cols
    this.rows = rows
    this.cells = blank(cols, rows)
    this.marks = zeroMarks(cols, rows)
    this.cx = 0
    this.cy = 0
    this.pending = ''
  }

  /** The raw grid, one string per row, right-trimmed. Wide glyphs keep a spacer. */
  rawRows(): string[] {
    return this.cells.map((row) => row.join('').replace(/\s+$/, ''))
  }

  /**
   * The grid as TEXT — the form assertions use.
   *
   * A wide glyph owns two cells (the glyph, then a spacer), so joining the raw
   * grid inserts a phantom space after every Chinese character and a real
   * substring like `默认 cwd` comes back as `默 认  cwd`. The spacers are dropped
   * here, which restores the string the program actually printed while leaving
   * genuine spaces between runs intact.
   */
  text(): string {
    return this.cells
      .map((row, y) => {
        let out = ''
        for (let x = 0; x < this.cols; x++) {
          if (this.marks[y][x] === M_SPACER) continue
          out += row[x]
        }
        return out.replace(/\s+$/, '')
      })
      .join('\n')
  }

  line(y: number): string {
    return this.text().split('\n')[y] ?? ''
  }

  contains(needle: string): boolean {
    return this.text().includes(needle)
  }

  /**
   * `text()` with the DELIBERATELY volatile parts masked — used to decide whether
   * the screen has stopped changing.
   *
   * Two things on this screen change on a timer, not on input: the composer caret
   * blinks (`TextInput` toggles `▊` / ` `) and the top bar's clock and runtime
   * counter tick every second. A settle test that compared the raw text would
   * never see two equal reads while the app sits idle, and would either time out
   * or — worse — return at a moment decided by where the blink happened to be.
   * Masking them is not hiding a defect: nothing under assertion depends on
   * either value, and a test that WANTS the caret asserts on `text()` directly.
   */
  stable(): string {
    return this.text()
      .replace(/\d{2}:\d{2}:\d{2}/g, '--:--:--')
      .replace(/▊/g, '·')
  }

  /** True when the row containing `needle` also contains all of `also`. */
  rowHas(needle: string, ...also: string[]): boolean {
    const row = this.text()
      .split('\n')
      .find((r) => r.includes(needle))
    return row !== undefined && also.every((a) => row.includes(a))
  }

  /** A printable flag map, for failure messages: what the screen looked like. */
  dump(): string {
    return this.text()
      .split('\n')
      .map((r, i) => `${String(i).padStart(2, ' ')}│${r}`)
      .join('\n')
  }
}

function blank(cols: number, rows: number): string[][] {
  return Array.from({ length: rows }, () => Array.from({ length: cols }, () => ' '))
}

function zeroMarks(cols: number, rows: number): number[][] {
  return Array.from({ length: rows }, () => new Array<number>(cols).fill(M_NONE))
}
