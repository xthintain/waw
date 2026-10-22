/**
 * Render a tree at a REAL terminal width.
 *
 * ink-testing-library hardcodes its own stdout to 100 columns, so anything
 * width-dependent (wrap/truncate decisions, the min-width notice) cannot be
 * exercised through it. This helper drives Ink's renderer directly with a
 * stdout whose `columns` is the width under test.
 */
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import type { ReactElement } from 'react'
import { render as inkRender } from 'ink'

const ESC_RE = new RegExp(String.fromCharCode(27) + '\\[[0-9;?]*[a-zA-Z]', 'g')
/** Last frame with visible text — Ink emits bare clear frames on redraws. */
function lastContentFrame(frames: string[]): string {
  for (let i = frames.length - 1; i >= 0; i--) {
    const t = (frames[i] ?? '').replace(ESC_RE, '')
    if (t.trim()) return frames[i]!
  }
  return frames[frames.length - 1] ?? ''
}

class FakeOut extends EventEmitter {
  isTTY = true
  frames: string[] = []
  constructor(private w: number) {
    super()
  }
  get columns() {
    return this.w
  }
  write = (frame: string) => this.frames.push(frame)
}

/**
 * A pull-based stdin — Ink reads input with `while ((chunk = stdin.read()))`, so
 * a fake that merely emits `data`/`readable` never delivers anything and every
 * key-injection test silently measures nothing. Backing it with a real Readable
 * makes `send()` land in `useInput`.
 */
class FakeIn extends Readable {
  isTTY = true
  constructor() {
    super({ encoding: 'utf8' })
  }
  setRawMode() {}
  ref() {}
  unref() {}
  _read() {}
  /** Deliver a key / escape sequence (Ink pulls it out with `read()`). */
  send(seq: string): void {
    this.push(seq)
  }
}

/**
 * Render `tree` in a window of `width` × `height`, with a stdin that can send
 * key sequences. Returns the live rows plus helpers; call `unmount()` when done.
 */
export async function mountInWindow(
  width: number,
  height: number,
  tree: ReactElement,
): Promise<{
  rows: () => string[]
  /** The last frame WITH content, ANSI intact (for color-accurate previews). */
  rawFrame: () => string
  send: (seq: string) => Promise<void>
  unmount: () => void
}> {
  // `readTerminalSize` prefers `getWindowSize()`; vitest's stdout can report a
  // 0-height window there, which renders an empty frame. Pin both sources.
  const real = process.stdout as unknown as {
    getWindowSize?: () => [number, number]
    rows?: number
    columns?: number
  }
  const prevWindow = real.getWindowSize
  const prev = { rows: real.rows, columns: real.columns }
  real.getWindowSize = () => [width, height]
  Object.defineProperty(process.stdout, 'rows', { value: height, configurable: true })
  Object.defineProperty(process.stdout, 'columns', { value: width, configurable: true })

  const stdout = new FakeOut(width)
  const stdin = new FakeIn()
  const inst = inkRender(tree, {
    stdout: stdout as never,
    stdin: stdin as never,
    debug: true,
    exitOnCtrlC: false,
    patchConsole: false,
  })
  await new Promise((r) => setTimeout(r, 60))

  const rows = () => {
    // Ink emits an empty clear frame on some redraws/unmounts; walk back to the
    // last frame that actually has content instead of trusting frames.at(-1).
    for (let i = stdout.frames.length - 1; i >= 0; i--) {
      const text = (stdout.frames[i] ?? '')
        // eslint-disable-next-line no-control-regex
        .replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')
      if (text.trim()) return text.split('\n')
    }
    return ['']
  }

  return {
    rows,
    rawFrame: () => lastContentFrame(stdout.frames),
    send: async (seq: string) => {
      stdin.send(seq)
      await new Promise((r) => setTimeout(r, 40))
    },
    unmount: () => {
      inst.unmount()
      real.getWindowSize = prevWindow
      Object.defineProperty(process.stdout, 'rows', { value: prev.rows, configurable: true })
      Object.defineProperty(process.stdout, 'columns', {
        value: prev.columns,
        configurable: true,
      })
    },
  }
}

/** Render `tree` at `width` columns; returns the last frame's plain-text rows. */
export async function renderAtWidth(
  width: number,
  tree: ReactElement,
  rows?: number,
): Promise<string[]> {
  // BOTH size sources must be pinned: `readTerminalSize` prefers
  // `getWindowSize()`, and vitest's stdout can report a window there — leaving
  // the App width-blind (it would plan the "everything" row and overflow).
  const real = process.stdout as unknown as {
    getWindowSize?: () => [number, number]
  }
  const prevWindow = real.getWindowSize
  real.getWindowSize = () => [width, rows ?? 24]
  Object.defineProperty(process.stdout, 'columns', { value: width, configurable: true })
  if (rows !== undefined) {
    Object.defineProperty(process.stdout, 'rows', { value: rows, configurable: true })
  }
  try {
    const stdout = new FakeOut(width)
    const inst = inkRender(tree, {
      stdout: stdout as never,
      stdin: new FakeIn() as never,
      debug: true,
      exitOnCtrlC: false,
      patchConsole: false,
    })
    // Take the frame BEFORE unmount, and walk back to the last NON-EMPTY one:
    // Ink emits bare clear frames on some redraws.
    await new Promise((r) => setTimeout(r, 40))
    const frame = lastContentFrame(stdout.frames)
    inst.unmount()
    return (
      frame
        // eslint-disable-next-line no-control-regex
        .replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')
        .split('\n')
    )
  } finally {
    real.getWindowSize = prevWindow
  }
}

/** Render at `width` but do NOT stub process.stdout's own columns. */
export async function renderUnknownWidth(tree: ReactElement): Promise<string[]> {
  Object.defineProperty(process.stdout, 'columns', { value: undefined, configurable: true })
  const stdout = new FakeOut(0)
  const inst = inkRender(tree, {
    stdout: stdout as never,
    stdin: new FakeIn() as never,
    debug: true,
    exitOnCtrlC: false,
    patchConsole: false,
  })
  await new Promise((r) => setTimeout(r, 40))
  const frame = lastContentFrame(stdout.frames)
  inst.unmount()
  return (
    frame
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')
      .split('\n')
  )
}
