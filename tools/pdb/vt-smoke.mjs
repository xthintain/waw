#!/usr/bin/env node
// Drive a program in a real ConPTY and render its final SCREEN.
//
// Raw byte streams cannot be read as text: Ink redraws with cursor moves, partial
// clears and erase-characters, so joining the bytes shows every intermediate frame
// at once — which is how a "welcome panel" reading once turned out to be an
// artifact of reading the stream instead of the screen. This emulates the VT
// sequences Ink actually emits and prints the resulting grid, so what you see is
// what the terminal would show.
//
// KNOWN LIMIT — read the grid as evidence, but not as the last word. A row that
// interleaves narrow ASCII runs with wide CJK runs under Ink's DIFF escapes can
// come back with a fragment displaced onto the next line, because the emulator
// implements the subset of VT that Ink emits rather than all of it. When such a
// row is the thing under review, confirm it against the raw stream (`● ` and
// `\x1b[1mshell::exec` do appear intact in the bytes) or measure the component
// directly at a pinned width — a wrong grid here once read as the app clipping
// text it had in fact rendered in full.
//
// CONFIGURATION IS ALL ENVIRONMENT. Driven from Git Bash, MSYS rewrites or
// silently DROPS argv that looks like a path or a bare number: `node -e 'argv'
// 110 32 x.json -- node cli.js` arrives as just ["D:\\…\\cli.js"] — size, script,
// `--` and program name all gone, leaving the PTY with no program to spawn. Env
// vars pass through untouched.
//
//   VT_COLS=110 VT_ROWS=32 VT_SCRIPT=s.json VT_CWD=<dir> \
//   VT_PROG=<exe> VT_ARGS='["arg1"]' node vt-smoke.mjs
import { spawn } from 'node-pty'
import { readFileSync } from 'node:fs'

const W = Number(process.env.VT_COLS ?? 110)
const H = Number(process.env.VT_ROWS ?? 32)
const { VT_SCRIPT: scriptFile, VT_CWD: cwd, VT_PROG: prog, VT_ARGS: argsJson } = process.env
if (!prog) {
  console.error("usage: VT_PROG=<exe> VT_ARGS='[]' [VT_SCRIPT=s.json] node vt-smoke.mjs")
  process.exit(2)
}
const args = argsJson ? JSON.parse(argsJson) : []
const script = !scriptFile ? [] : JSON.parse(readFileSync(scriptFile, 'utf8'))

const grid = Array.from({ length: H }, () => Array.from({ length: W }, () => ' '))
let cx = 0
let cy = 0
let saved = { x: 0, y: 0 }

/** VT_DEBUG=1 → a per-poll trace on stderr, for when the grid comes back blank. */
const DEBUG = process.env.VT_DEBUG === '1'
const seen = { bytes: 0, puts: 0, csi: 0 }

/**
 * East Asian Wide / Fullwidth code points occupy TWO cells.
 *
 * Without this the grid was one cell per CHARACTER, so every Chinese row was
 * drawn N cells too short (N = its wide-glyph count) and the app looked as if it
 * had clipped text it had in fact rendered in full: `● shell::exec …` read back
 * as `●shell::exe …`. That is a bug in the measuring tool, not in the program
 * being measured — and since this tool exists to check a Chinese-language TUI, it
 * made the checks blind to the very rows under review.
 *
 * Ambiguous-width glyphs (● ▤ ◉, box drawing ─ │ ╭) are deliberately NOT here:
 * they measure 1 in the Western locale these terminals run in, which is why the
 * frames line up.
 */
function isWide(cp) {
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

function put(ch) {
  if (ch === '\n') {
    cy = Math.min(cy + 1, H - 1)
    return
  }
  if (ch === '\r') {
    cx = 0
    return
  }
  const wide = isWide(ch.codePointAt(0) ?? 0)
  if (cx >= W) {
    cx = 0
    cy = Math.min(cy + 1, H - 1)
  }
  grid[cy][cx] = ch
  // The second cell is a spacer so the printed row keeps its column alignment.
  if (wide && cx + 1 < W) grid[cy][cx + 1] = ' '
  cx += wide ? 2 : 1
  seen.puts++
}

/** Apply one CSI sequence. Only the subset Ink emits is implemented. */
function csi(params, final) {
  const n = params === '' ? [] : params.split(';').map((s) => (s === '' ? 0 : Number(s)))
  const p0 = n[0] ?? 0
  switch (final) {
    case 'H':
    case 'f': {
      cy = Math.max(0, Math.min((n[0] ?? 1) - 1, H - 1))
      cx = Math.max(0, Math.min((n[1] ?? 1) - 1, W - 1))
      break
    }
    case 'A':
      cy = Math.max(0, cy - (p0 || 1))
      break
    case 'B':
      cy = Math.min(H - 1, cy + (p0 || 1))
      break
    case 'C':
      cx = Math.min(W - 1, cx + (p0 || 1))
      break
    case 'D':
      cx = Math.max(0, cx - (p0 || 1))
      break
    case 'G':
      cx = Math.max(0, Math.min((p0 || 1) - 1, W - 1))
      break
    case 'd':
      cy = Math.max(0, Math.min((p0 || 1) - 1, H - 1))
      break
    case 'J': {
      // 0 = cursor→end, 1 = start→cursor, 2 = whole screen, 3 = scrollback
      if (p0 === 2 || p0 === 3) {
        for (let y = 0; y < H; y++) grid[y].fill(' ')
      } else if (p0 === 0) {
        for (let x = cx; x < W; x++) grid[cy][x] = ' '
        for (let y = cy + 1; y < H; y++) grid[y].fill(' ')
      } else if (p0 === 1) {
        for (let y = 0; y < cy; y++) grid[y].fill(' ')
        for (let x = 0; x <= cx; x++) grid[cy][x] = ' '
      }
      break
    }
    case 'K': {
      if (p0 === 0) for (let x = cx; x < W; x++) grid[cy][x] = ' '
      else if (p0 === 1) for (let x = 0; x <= cx; x++) grid[cy][x] = ' '
      else if (p0 === 2) grid[cy].fill(' ')
      break
    }
    case 'X': {
      // Erase `n` characters from the cursor WITHOUT moving it (ECH). Ink emits
      // this hundreds of times per frame to blank the gap before a right-aligned
      // cell, so ignoring it is not cosmetic: text from the previous frame stays
      // on the grid and you read a screen that never existed.
      const n = p0 || 1
      for (let x = cx; x < Math.min(cx + n, W); x++) grid[cy][x] = ' '
      break
    }
    case 's':
      saved = { x: cx, y: cy }
      break
    case 'u':
      cx = saved.x
      cy = saved.y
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

/*
 * The parser is a character-by-character state machine, not a regex over the
 * buffer. Two bugs made that necessary, both silent:
 *
 *  - Testing each char against the CSI final-byte class `[@-~]` terminated at the
 *    introducer, because `[` IS in that range (0x5B): `ESC [ 9001 h` was swallowed
 *    and `9001h` printed as literal text.
 *  - Writing the control characters as LITERALS lost them. ESC (0x1B) and BEL
 *    (0x07) are invisible, so a write round-trip collapsed them to empty strings —
 *    `ch === ''` is never true, so ESC was never recognised and the frame read as
 *    garbage. They are named by CODE here, which no round-trip can mangle.
 */
const S_TEXT = 0
const S_ESC = 1
const S_CSI = 2
const S_OSC = 3
const ESC = 0x1b
const BEL = 0x07
const NUL = 0x00
const LF = 0x0a
const CR = 0x0d
let state = S_TEXT
let body = ''

function feed(buf) {
  seen.bytes += buf.length
  for (const ch of buf) {
    const code = ch.charCodeAt(0)
    if (state === S_TEXT) {
      if (code === ESC) {
        state = S_ESC
        continue
      }
      if (code === BEL || code === NUL) continue
      put(code === LF ? '\n' : code === CR ? '\r' : ch)
      continue
    }
    if (state === S_ESC) {
      if (ch === '[') {
        state = S_CSI
        body = ''
        continue
      }
      // OSC (`ESC ]`) runs to BEL or ST; anything else is a 2-char escape.
      state = ch === ']' ? S_OSC : S_TEXT
      continue
    }
    if (state === S_OSC) {
      if (code === BEL) state = S_TEXT
      continue
    }
    // CSI: parameters, then a final byte in [@-~].
    if (ch >= '@' && ch <= '~') {
      seen.csi++
      csi(body.replace(/^[?<>!=]/, ''), ch)
      state = S_TEXT
      body = ''
      continue
    }
    body += ch
    // A malformed/huge sequence must not swallow the rest of the stream.
    if (body.length > 64) {
      state = S_TEXT
      body = ''
    }
  }
}

const pty = spawn(prog, args, {
  cols: W,
  rows: H,
  ...(cwd ? { cwd } : {}),
  env: { ...process.env, TERM: 'xterm-256color' },
})
pty.onData(feed)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const settled = { done: false, code: null }
pty.onExit(({ exitCode }) => {
  settled.done = true
  settled.code = exitCode
})

/**
 * Wait for the screen to go quiet: two consecutive reads 200ms apart match, and
 * at least `minMs` has passed.
 *
 * Both guards are load-bearing, and getting either wrong makes this tool lie:
 *
 *  - Quiet-on-blank: a grid that has not been drawn yet is all spaces, so two
 *    reads match immediately and "quiet" passes on an empty screen.
 *  - Hence `minMs`, and hence it must outlast a COLD BOOT. Measured: `node + ink`
 *    in a fresh ConPTY paints its first real frame at t≈4.8s — the 400ms floor
 *    this started with returned straightaway on the blank grid, the FINAL dump
 *    printed nothing, and `process.exit` killed the child before it ever drew.
 *    That reads as "the app rendered nothing", the most misleading failure a
 *    smoke test can report, so the floor is a boot budget, not a debounce.
 */
async function settle(ms = 20_000, minMs = 7000) {
  const start = Date.now()
  let last = ''
  const deadline = start + ms
  while (Date.now() < deadline) {
    await sleep(200)
    const now = grid.map((r) => r.join('')).join('\n')
    if (DEBUG) {
      process.stderr.write(
        `[poll bytes=${seen.bytes} puts=${seen.puts} csi=${seen.csi} ink=${now.replace(/[ \n]/g, '').length}]\n`,
      )
    }
    if (now === last && Date.now() - start >= minMs) return
    last = now
  }
}

function dump(label) {
  console.log(`\n===== ${label} =====`)
  for (const row of grid) console.log(row.join('').replace(/\s+$/, ''))
}

for (const step of script) {
  if (step.wait) await sleep(step.wait)
  // Settle BEFORE keys so the target is idle enough to accept them…
  if (step.settleBeforeMs) await settle(step.settleBeforeMs)
  if (step.keys) pty.write(step.keys)
  // …and AFTER them, so the snapshot shows the app's response rather than the
  // keypress still sitting in the input buffer. Snapshotting straight after
  // `pty.write` captured the typed text unsubmitted every time.
  if (step.settleMs || step.snapshot) await settle(step.settleMs ?? 20_000)
  if (step.snapshot) dump(step.snapshot)
}
await settle(20_000)
dump('FINAL')
console.log(`\n[exited=${settled.done} code=${settled.code}]`)
pty.kill()
process.exit(0)
