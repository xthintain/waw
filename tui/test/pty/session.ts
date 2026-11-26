/**
 * A real PTY session running the real `waw`, driven by keys and read back
 * through `Screen`.
 *
 * WHY A REAL PTY. The in-process tests (`ink-testing-library`) render the React
 * tree against a fake stdout: they cannot see whether the bytes the app writes
 * are a screen a terminal can display, and they never exercise `cli.tsx`'s
 * bootstrap (cursor hiding, mouse reporting), Ink's raw-mode stdin, the
 * keypress parser, or SIGWINCH reflow. Every defect this suite has caught so far
 * lived in exactly those places.
 *
 * DETERMINISM. The suite must never reach a real model. A test that runs a turn
 * passes `config` (see `fake-llm.ts`): it is written to the sandbox's
 * `config.json` before spawn, pointing the child at a local scripted endpoint.
 * `TUI_CONFIG_DIR` is a fresh temp dir, so no developer `~/.waw` leaks in, and
 * `WAW_LLM_API_KEY` is DELETED from the child env, because a developer with it
 * exported would otherwise win over the file and turn every assertion into a
 * live completion. `WAW_WS_ROOT` is redirected too, so a test that drives a file
 * tool cannot read or write the checkout it is running in.
 *
 * KEYS ARE WRITTEN THE WAY A HUMAN SENDS THEM — text and Enter as separate
 * writes. That is pacing, not a workaround: a terminal delivers what the user
 * typed as it arrives, so this is the shape the app was built against. The
 * coalesced form is the harder case and has its own file (`input.pty.test.ts`),
 * because Ink does not split a CR out of a single read — the app fixes that at
 * the input seam (`src/input/keys.ts`, `chunkToKeyEvents`), and one test writes
 * `"text\r"` in one go to pin it.
 */
import { spawn, type IPty } from 'node-pty'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Screen } from './screen.js'

const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

/** Keys the app binds, as the bytes a terminal sends for them. */
export const KEYS = {
  enter: '\r',
  escape: '\x1b',
  /** DEL. Ink names 0x7f `backspace`; 0x08 is ctrl+h. */
  backspace: '\x7f',
  tab: '\t',
  space: ' ',
  up: '\x1b[A',
  down: '\x1b[B',
  left: '\x1b[D',
  right: '\x1b[C',
  pageUp: '\x1b[5~',
  pageDown: '\x1b[6~',
  home: '\x1b[H',
  end: '\x1b[F',
  /** ctrl+<letter> is the letter's code point minus 0x60. */
  ctrl: (letter: string) => String.fromCharCode(letter.toLowerCase().charCodeAt(0) - 0x60),
} as const

export type KeyName = Exclude<keyof typeof KEYS, 'ctrl'>

export interface PtySessionOptions {
  cols?: number
  rows?: number
  /** Override the program under test. Defaults to the built `dist/cli.js`. */
  entry?: string
  /** Extra child env on top of the sandboxed baseline. */
  env?: Record<string, string>
  /**
   * Written as `<configDir>/config.json` before the child spawns. A turn test
   * passes `startEchoModel().config` so the run goes to the fake endpoint.
   */
  config?: Record<string, unknown>
}

export class PtySession {
  readonly screen: Screen
  /** Everything the program has written, verbatim — for the bootstrap asserts. */
  raw = ''
  /** The sandboxed config dir, exposed so a test can inspect what was persisted. */
  readonly configDir: string
  readonly workspaceDir: string

  private pty: IPty | null = null
  /** Resolves when the child is really gone — see `dispose`. */
  private exited: Promise<void> | null = null
  private readonly opts: Required<Pick<PtySessionOptions, 'cols' | 'rows' | 'entry'>> &
    PtySessionOptions

  constructor(opts: PtySessionOptions = {}) {
    const cols = opts.cols ?? 110
    const rows = opts.rows ?? 34
    const entry = opts.entry ?? process.env.TUI_PTY_ENTRY ?? join(PKG_ROOT, 'dist', 'cli.js')
    this.opts = { ...opts, cols, rows, entry }
    this.screen = new Screen(cols, rows)
    const sandbox = mkdtempSync(join(tmpdir(), 'waw-tui-pty-'))
    this.configDir = join(sandbox, 'cfg')
    this.workspaceDir = join(sandbox, 'ws')
  }

  /** Spawn the program and wait for its first real frame. */
  async start(bootTimeoutMs = 30_000): Promise<void> {
    const entry = this.opts.entry
    if (!existsSync(entry)) {
      throw new Error(
        `pty: no program at ${entry}. Build it first — pnpm --filter @waw/tui test:pty does that for you.`,
      )
    }
    mkdirSync(this.configDir, { recursive: true })
    mkdirSync(this.workspaceDir, { recursive: true })
    if (this.opts.config) {
      writeFileSync(join(this.configDir, 'config.json'), JSON.stringify(this.opts.config, null, 2))
    }
    const env = { ...process.env, ...this.opts.env } as Record<string, string>
    // The sandbox, and the two variables that decide whether a real model is hit.
    env.TUI_CONFIG_DIR = this.configDir
    env.WAW_WS_ROOT = this.workspaceDir
    delete env.WAW_LLM_API_KEY
    delete env.TUI_PTY_ENTRY
    env.TERM = 'xterm-256color'

    this.pty = spawn(process.execPath, [entry], {
      name: 'xterm-256color',
      cols: this.opts.cols,
      rows: this.opts.rows,
      cwd: PKG_ROOT,
      env,
    })
    this.pty.onData((d) => {
      this.raw += d
      this.screen.feed(d)
    })
    this.exited = new Promise<void>((resolve) => this.pty?.onExit(() => resolve()))
    // The footer only exists once the shell has painted; a blank grid is all
    // spaces, so "wait for quiet" would pass on nothing. Wait for the marker.
    await this.waitFor('enter send', bootTimeoutMs)
  }

  /** Write bytes, exactly, as one read on the child's side. */
  write(data: string): void {
    if (!this.pty) throw new Error('pty: session not started')
    this.pty.write(data)
  }

  /**
   * Press one key. Each key is its own write so the app sees it the way a
   * terminal delivers a discrete press.
   */
  async key(k: KeyName): Promise<void> {
    this.write(KEYS[k])
    await pause(40)
  }

  /** ctrl+<letter>, its own write. */
  async ctrl(letter: string): Promise<void> {
    this.write(KEYS.ctrl(letter))
    await pause(40)
  }

  /** Type text without pressing anything. */
  async type(text: string): Promise<void> {
    this.write(text)
    await pause(80)
  }

  /**
   * Type text and press Enter, as two separate writes.
   *
   * The pause is not load-bearing for the app (a coalesced pair still submits —
   * that fix is pinned in `input.pty.test.ts`); it keeps the two reads distinct so
   * a failure here points at the submit path, not at bag-of-bytes delivery.
   */
  async submit(text: string): Promise<void> {
    await this.type(text)
    await this.key('enter')
  }

  /** Poll until the SCREEN contains `needle`, or fail with what was on screen. */
  async waitFor(needle: string, timeoutMs = 20_000, pollMs = 50): Promise<string> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (this.screen.contains(needle)) return this.screen.text()
      await pause(pollMs)
    }
    throw new Error(
      `pty: waited ${timeoutMs}ms for ${JSON.stringify(needle)}; screen was:\n${this.screen.dump()}`,
    )
  }

  /**
   * Poll until the SCREEN no longer contains `needle` — the mirror of `waitFor`.
   *
   * An assertion that something DISAPPEARS has to poll for its absence. `settle`
   * does not do this: it only proves the screen stopped changing, so a repaint
   * that has not happened yet reads as "already gone" — which is right on a quiet
   * machine and wrong under load, i.e. a flake nobody can reproduce.
   */
  async waitForGone(needle: string, timeoutMs = 20_000, pollMs = 50): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (!this.screen.contains(needle)) return
      await pause(pollMs)
    }
    throw new Error(
      `pty: ${JSON.stringify(needle)} still on screen after ${timeoutMs}ms:\n${this.screen.dump()}`,
    )
  }

  /** Poll until the screen STOPS CHANGING for a moment (and `minMs` has passed). */
  async settle(minMs = 400, quietMs = 200, timeoutMs = 20_000): Promise<void> {
    const start = Date.now()
    const deadline = start + timeoutMs
    // `stable()`, not `text()`: the caret blinks and the clock ticks, so the raw
    // text never repeats while the app is idle. See `Screen.stable`.
    let last = this.screen.stable()
    let lastChange = Date.now()
    while (Date.now() < deadline) {
      await pause(60)
      const now = this.screen.stable()
      if (now !== last) {
        last = now
        lastChange = Date.now()
      } else if (Date.now() - lastChange >= quietMs && Date.now() - start >= minMs) {
        return
      }
    }
  }

  /** The current screen as text. */
  snapshot(): string {
    return this.screen.text()
  }

  /** Resize the pty; the program is expected to repaint at the new geometry. */
  async resize(cols: number, rows: number): Promise<void> {
    if (!this.pty) throw new Error('pty: session not started')
    this.screen.resize(cols, rows)
    this.pty.resize(cols, rows)
    await this.settle(300)
  }

  /**
   * Kill the child, wait for it to really exit, then remove the sandbox.
   *
   * The wait is what makes this safe on Windows: the kernel opens `meta.sqlite`
   * (plus its `-wal`/`-shm`) in the config dir, and a directory holding a file
   * an exiting process has not yet released cannot be deleted — the first version
   * of this tore the temp dir down beside a dying child and failed three suites'
   * teardown with EPERM after every test in them had passed. The retry loop
   * covers the residual handle the OS takes a moment to drop, and a sandbox left
   * behind in the OS temp dir is not worth failing a green run over.
   */
  async dispose(): Promise<void> {
    const pty = this.pty
    this.pty = null
    if (pty) {
      try {
        pty.kill()
      } catch {
        /* already gone */
      }
      await Promise.race([this.exited ?? pause(0), pause(3_000)])
    }
    const sandbox = dirname(this.configDir)
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        rmSync(sandbox, { recursive: true, force: true })
        return
      } catch {
        await pause(100)
      }
    }
  }
}

export function pause(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}
