/**
 * The PTY suite's measuring instrument, unit-tested on its own.
 *
 * `Screen` decides what every assertion in `test/pty/` is allowed to see, so a
 * bug in it is a bug in the whole suite — and a silent one, because a wrong grid
 * reads as a wrong program. Every case below is one that was actually paid for:
 * the wide-glyph cell count, the erase-character that Ink emits per frame, and
 * the synchronized-update bracket whose absence made a clean frame read as two
 * frames merged.
 *
 * This lives in the FAST track (not `test/pty/`) on purpose: the instrument has
 * to be verified by the gate everybody runs, not only by the opt-in PTY runner.
 */
import { describe, expect, it } from 'vitest'
import { Screen, isWide } from './pty/screen.js'

/** A frame as Ink writes one: bracketed by mode 2026. */
const frame = (body: string): string => `\x1b[?2026h${body}\x1b[?2026l`
/** Erase the whole line, then write `text` and start the next row. */
const row = (text: string): string => `\x1b[2K${text}\r\n`

describe('wide glyphs', () => {
  it('counts a CJK glyph as two cells, and text() hides the spacer', () => {
    // `默认 cwd` is five display cells: 2 + 2 + 1 (space) + 3. Reading it back
    // from a per-CHARACTER grid yielded `默 认  cwd`, i.e. the suite saw a
    // different string from the one the program printed.
    const s = new Screen(20, 2)
    s.feed(frame(row('默认 cwd')))
    expect(s.line(0)).toBe('默认 cwd')
    // The spacer is real in the grid — it is what keeps the columns aligned, and
    // it is why the raw grid must never be used for assertions: each CJK glyph
    // contributes one, so `默 认  cwd` (two spaces before `cwd`: two spacers plus
    // the string's own) is what the joined cells really contain.
    expect(s.rawRows()[0]).toBe('默 认  cwd')
  })

  it('does not treat the app’s ambiguous-width glyphs as wide', () => {
    // If these measured 2 here the frames would stop lining up with reality,
    // because the terminal this app targets renders them in one cell.
    for (const g of ['●', '│', '─', '░', '◔', '↓', '◆', '≡', '✶', '§', '■']) {
      expect(isWide(g.codePointAt(0) ?? 0), `${g} must be narrow`).toBe(false)
    }
    expect(isWide('默'.codePointAt(0) ?? 0)).toBe(true)
  })
})

describe('erase sequences', () => {
  it('EL(2) clears the whole row regardless of the cursor column', () => {
    const s = new Screen(10, 2)
    s.feed(frame(row('abcdef')))
    // `row` leaves the cursor on the NEXT line, so step back up before clearing.
    s.feed(frame('\x1b[1A\x1b[2K'))
    expect(s.line(0)).toBe('')
  })

  it('ECH blanks cells WITHOUT moving the cursor', () => {
    // Ink emits this per frame to open a gap before a right-aligned cell. Ignored,
    // the previous frame's characters stay on the grid and you read a screen that
    // never existed.
    const s = new Screen(10, 2)
    s.feed(frame(row('abcdef')))
    // Back to the start of the row, erase 3, then write — the rest must survive.
    s.feed(frame('\x1b[1A\x1b[1G\x1b[3XXYZ'))
    expect(s.line(0)).toBe('XYZdef')
  })
})

describe('synchronized update (mode 2026)', () => {
  it('holds a half-drawn frame instead of showing it', () => {
    const s = new Screen(20, 3)
    s.feed(frame(row('settled')))
    expect(s.line(0)).toBe('settled')

    // The next frame has begun and already erased the row, but has not written
    // its replacement yet. A reader that applied this would see an empty screen
    // and report "the app cleared itself".
    s.feed('\x1b[?2026h\x1b[1A\x1b[2K')
    expect(s.line(0)).toBe('settled')

    // Closing the bracket applies the whole frame at once.
    s.feed('\x1b[?2026l')
    expect(s.line(0)).toBe('')
  })

  it('applies a complete frame when the bracket and its bytes arrive together', () => {
    const s = new Screen(20, 3)
    s.feed(frame(row('one') + row('two')))
    expect(s.line(0)).toBe('one')
    expect(s.line(1)).toBe('two')
  })

  it('reassembles a frame split across chunks at an arbitrary byte', () => {
    const s = new Screen(20, 3)
    const full = frame(row('alpha') + row('beta'))
    for (const ch of full) s.feed(ch)
    expect(s.line(0)).toBe('alpha')
    expect(s.line(1)).toBe('beta')
  })
})

describe('resize', () => {
  it('moves the bounds with the grid, so a clear at the new size stays in range', () => {
    // The PTY suite resizes the screen in step with the pty. When the bounds did
    // not follow, a full-screen clear iterated to the OLD row count and indexed
    // past the end of the new grid — a throw from inside a stream callback, which
    // reads as a crash in the program under test rather than in the instrument.
    const s = new Screen(10, 4)
    s.feed(frame(row('abcd')))
    s.resize(6, 2)
    expect(s.cols).toBe(6)
    expect(s.rows).toBe(2)
    expect(s.line(0)).toBe('')

    s.feed(frame('\x1b[2J'))
    expect(s.text()).toBe('\n')
  })
})

describe('the parser', () => {
  it('ignores an OSC title instead of printing it', () => {
    const s = new Screen(20, 2)
    s.feed(frame('\x1b]0;waw-tui\x07visible'))
    expect(s.line(0)).toBe('visible')
  })

  it('does not swallow text after a CSI whose introducer is `[`', () => {
    // `[` is inside the CSI final-byte class, so a naive scan terminates at the
    // introducer and prints `9001h` as literal text.
    const s = new Screen(20, 2)
    s.feed(frame('\x1b[9001hok'))
    expect(s.line(0)).toBe('ok')
  })

  it('keeps a partial escape sequence across a chunk boundary', () => {
    const s = new Screen(20, 2)
    s.feed(frame('\x1b[1')) // an incomplete CSI
    s.feed('Gmid')
    expect(s.line(0)).toBe('mid')
  })
})
