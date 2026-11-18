import { describe, expect, it } from 'vitest'
import { Box } from 'ink'
import { render } from 'ink-testing-library'
import { createElement } from 'react'
import { App } from '../src/app.js'
import { mountInWindow } from './render-real.js'
import { readTerminalSize } from '../src/lib/terminal-size.js'
import type { Feed } from '../src/feed/feed.js'
import type { AgentEvent } from '../src/feed/events.js'

describe('App renders (design board chrome + stream)', () => {
  it('empty first-run shows the shell chrome + new-conversation template (no demo splash)', async () => {
    // Rendered at a pinned 120×34, not ink-testing-library's default 100×?, for
    // two measured reasons. The header SHEDS clusters as the terminal narrows
    // (the design's responsive rule), and at 100 columns the branch chip is
    // squeezed to a truncated `desktop-vscod` — the header working, but it makes
    // a whole-string assertion measure the width instead of the chrome. And the
    // welcome card is ~20 rows tall, so a short window clips its changelog and
    // the version line never paints. Pin the size this test is asking about.
    const t = await mountInWindow(120, 34, createElement(App))
    const frame = t.rows().join('\n')
    t.unmount()
    // The shell chrome still frames the idle state.
    expect(frame).toContain('◆')
    expect(frame).toContain('desktop-vscode')
    // A fresh session opens with the real new-conversation template (program
    // info + changelog), not the demo splash.
    expect(frame).toContain('Changelog')
    expect(frame).toContain('v0.1.99')
    // The demo splash — branding, tagline, tips, starters — is gone.
    expect(frame).not.toContain('WAW')
    expect(frame).not.toContain('your agent in the terminal')
    expect(frame).not.toContain('部署当前服务')
  })

  it('typing + enter drives the app — the user prompt appears exactly once', async () => {
    const { lastFrame, stdin, unmount } = render(<App />)
    stdin.write('deploy the gateway')
    stdin.write('\r')
    await new Promise((r) => setImmediate(r))
    const frame = lastFrame()
    unmount()
    // The prompt renders once: the frontend owns the user block (optimistic on
    // submit) and the kernel must not re-emit it (regression: showed twice).
    const occurrences = frame.split('deploy the gateway').length - 1
    expect(occurrences).toBe(1)
  })

  it('/ opens the command dropdown above the input', async () => {
    const { lastFrame, stdin, unmount } = render(<App />)
    stdin.write('/')
    await new Promise((r) => setTimeout(r, 40))
    const frame = lastFrame()
    unmount()
    // The dropdown chrome + entries.
    expect(frame).toContain('/ commands')
    expect(frame).toContain('type to filter')
    expect(frame).toContain('/new')
  })

  it('/plugins opens the registry overlay (lists the shipped skill books)', async () => {
    const { lastFrame, stdin, unmount } = render(<App />)
    stdin.write('/plugins')
    // Let ink settle the palette before Enter, else the return coalesces into
    // the typed buffer and never picks the command.
    await new Promise((r) => setTimeout(r, 60))
    stdin.write('\r')
    // Only the registry overlay renders this header line.
    const ok = await waitFrame(lastFrame, 'the host renders what each plugin reports')
    const frame = lastFrame()
    unmount()
    expect(ok).toBe(true)
    // The one thing a real run is guaranteed to have is the shipped skill books:
    // they are seeded into the config dir at boot and listed here like any other
    // file-transport server. Their presence is also what proves the seeder ran
    // before the hub was built.
    expect(frame).toContain('waw-tools')
    expect(frame).toContain('file')
  })

  it('a second submit while running routes to feed.queue, not a fresh run', async () => {
    const ran: string[] = []
    const queued: string[] = []
    const testFeed: Feed = {
      subscribe() {
        return () => {}
      },
      run(prompt) {
        ran.push(prompt)
      },
      queue(prompt) {
        queued.push(prompt)
      },
      respond() {},
      cancel() {},
    }
    const { stdin, unmount } = render(<App feed={testFeed} />)
    // Let each typed line flush to the reducer before Enter, else ink-testing
    // coalesces the inputChar and submit dispatches into one render and the app
    // reads a stale (empty) input buffer.
    stdin.write('what can you do')
    await new Promise((r) => setTimeout(r, 30))
    stdin.write('\r')
    await new Promise((r) => setImmediate(r))
    stdin.write('list your tools')
    await new Promise((r) => setTimeout(r, 30))
    stdin.write('\r')
    await new Promise((r) => setImmediate(r))
    unmount()
    // First send is a fresh run; the mid-turn send is queued, not dropped.
    expect(ran).toEqual(['what can you do'])
    expect(queued).toEqual(['list your tools'])
  })
})

/** Poll the rendered frame until `needle` appears (registry/overlay are effect-driven). */
async function waitFrame(frame: () => string, needle: string, ms = 2000): Promise<boolean> {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if (frame().includes(needle)) return true
    await new Promise((r) => setTimeout(r, 10))
  }
  return false
}

describe('App renders (HITL)', () => {
  it('shows a pending hitl prompt above the input and routes the submit answer to feed.respond', async () => {
    const responded: { id: string; answer: string }[] = []
    const ran: string[] = []
    let emit: (e: AgentEvent) => void = () => {}
    const testFeed: Feed = {
      subscribe(cb) {
        emit = cb
        cb({ type: 'hitl', id: 'a', prompt: '允许执行?', suggest: 'yes' })
        return () => {}
      },
      respond(id, answer) {
        responded.push({ id, answer })
        emit({ type: 'hitlDone', id })
      },
      run(prompt) {
        ran.push(prompt)
      },
      cancel() {},
      queue() {},
    }
    const { lastFrame, stdin, unmount } = render(<App feed={testFeed} />)
    const shown = await waitFrame(lastFrame, '允许执行')
    expect(shown).toBe(true)
    expect(lastFrame()).toContain('yes')

    stdin.write('deploy-allow-123')
    // Let ink commit the typed chars into the input buffer before Enter,
    // else the return coalesces into the buffer and never becomes a submit.
    await new Promise((r) => setTimeout(r, 60))
    stdin.write('\r')
    await new Promise((r) => setImmediate(r))
    const frame = lastFrame()
    unmount()

    expect(responded).toEqual([{ id: 'a', answer: 'deploy-allow-123' }])
    // The pending hitl routes to respond, so the normal submit path (feed.run)
    // must never fire.
    expect(ran).toEqual([])
    // The emitted hitlDone cleared the prompt, and the answer was not appended
    // as a user block nor left in the input buffer.
    expect(frame).not.toContain('允许执行')
    expect(frame).not.toContain('deploy-allow-123')
  })
})

describe('App renders (agent-turn frame lifecycle)', () => {
  /** Strip ANSI CSI sequences so asserted text is contiguous. */
  function stripAnsi(s: string): string {
    // eslint-disable-next-line no-control-regex
    return s.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '')
  }

  it('a running turn shows the live working bottom marker on the rail', async () => {
    const testFeed: Feed = {
      subscribe(cb) {
        cb({ type: 'block', block: { kind: 'open', label: 'agent' } })
        cb({ type: 'state', state: 'run' })
        return () => {}
      },
      run() {},
      respond() {},
      cancel() {},
      queue() {},
    }
    const { lastFrame, unmount } = render(<App feed={testFeed} />)
    const shown = await waitFrame(lastFrame, 'working')
    const frame = stripAnsi(lastFrame())
    unmount()
    expect(shown).toBe(true)
    expect(frame).toContain('working')
    expect(frame).toContain('┃')
  })

  it('a done turn settles the frame and folds close stats into the runtime', async () => {
    const testFeed: Feed = {
      subscribe(cb) {
        cb({ type: 'block', block: { kind: 'open', label: 'agent' } })
        cb({ type: 'block', block: { kind: 'text', text: 'ok' } })
        cb({
          type: 'block',
          block: {
            kind: 'close',
            stats: { durationMs: 2100, llmMs: 1400, toolMs: 700, toolCount: 1 },
          },
        })
        cb({ type: 'state', state: 'done' })
        return () => {}
      },
      run() {},
      respond() {},
      cancel() {},
      queue() {},
    }
    const { lastFrame, unmount } = render(<App feed={testFeed} />)
    const shown = await waitFrame(lastFrame, 'llm 1.4s')
    const frame = stripAnsi(lastFrame())
    unmount()
    expect(shown).toBe(true)
    // The close line carries the measured split; the header runtime shows the
    // folded ledger (00:00:02), not a ticking wall clock.
    expect(frame).toContain('done')
    expect(frame).toContain('llm 1.4s')
    expect(frame).toContain('00:00:02')
    expect(frame).not.toContain('working')
  })
})

describe('App renders (thinking segment lifecycle)', () => {
  /** Strip ANSI CSI sequences so asserted text is contiguous. */
  function stripAnsi(s: string): string {
    // eslint-disable-next-line no-control-regex
    return s.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '')
  }

  const thinkFeed = (): Feed => ({
    subscribe(cb) {
      cb({ type: 'block', block: { kind: 'open', label: 'agent' } })
      // Three reasoning deltas + an answer: the deltas must merge into ONE
      // segment (three logical lines) instead of one row per delta.
      for (const t of [
        '看日志：端口 8080 被占。\n',
        '先查占用进程，确认 PID。\n',
        '别急着 kill，先看父进程。',
      ])
        cb({ type: 'block', block: { kind: 'thinking', text: t } })
      cb({ type: 'block', block: { kind: 'text', text: '端口被占了。' } })
      cb({ type: 'block', block: { kind: 'close' } })
      cb({ type: 'state', state: 'done' })
      return () => {}
    },
    run() {},
    respond() {},
    cancel() {},
    queue() {},
  })

  it('merges streamed reasoning into one summary row after it settles', async () => {
    const { lastFrame, unmount } = render(<App feed={thinkFeed()} />)
    const ok = await waitFrame(lastFrame, 'thought ·')
    const frame = stripAnsi(lastFrame())
    unmount()
    expect(ok).toBe(true)
    // The hint names the key AND the pointer — and only the segment `ctrl+e`
    // actually targets says so (a page can show several reasoning segments).
    expect(frame).toContain('ctrl+e or click')
    // One summary row, not one row per streamed delta.
    expect(frame.split('thought ·').length - 1).toBe(1)
    expect(frame).not.toContain('thinking ·')
  })

  it('ctrl+e expands the segment into a window with a position readout', async () => {
    const { lastFrame, stdin, unmount } = render(<App feed={thinkFeed()} />)
    await waitFrame(lastFrame, 'thought ·')
    stdin.write('\x05') // ctrl+e
    const ok = await waitFrame(lastFrame, 'expanded')
    // Let the one-shot reveal/collapse transition finish before reading the
    // position readout (it reports the ANIMATED window while transitioning).
    await new Promise((r) => setTimeout(r, 450))
    const frame = stripAnsi(lastFrame())
    unmount()
    expect(ok).toBe(true)
    expect(frame).toContain('lines 1–3 / 3')
    expect(frame).toContain('collapse')
  })
})

describe('App renders (reasoning effort switch)', () => {
  const spyFeed = (pushed: string[]): Feed => ({
    subscribe() {
      return () => {}
    },
    run() {},
    respond() {},
    cancel() {},
    queue() {},
    setReasoning(effort) {
      pushed.push(effort)
    },
  })

  it('ctrl+r advances the chip and pushes the level to the kernel', async () => {
    const pushed: string[] = []
    // A REAL window (120 columns): the merged header drops chips it cannot fit,
    // and the reasoning chip must survive at this width for the assertion.
    const t = await mountInWindow(120, 20, createElement(App, { feed: spyFeed(pushed) }))
    expect(t.rows().join('\n')).toContain('◎ off')
    await t.send('\x12') // ctrl+r
    const frame = t.rows().join('\n')
    t.unmount()
    expect(frame).toContain('◎ low')
    expect(pushed).toEqual(['low'])
  })

  it('the boot seed is never pushed back (config wins over the UI default)', async () => {
    const pushed: string[] = []
    const testFeed: Feed = {
      ...spyFeed(pushed),
      // How the real feed reports its config-derived header values.
      metrics: () => ({ model: 'cfg-model', reasoning: 'high' }),
    }
    const t = await mountInWindow(120, 20, createElement(App, { feed: testFeed }))
    const frame = t.rows().join('\n')
    t.unmount()
    // The FIRST frame already shows config, and the UI default ('off') was
    // never pushed back to the kernel.
    expect(frame).toContain('◎ high')
    expect(pushed).toEqual([])
  })
})

describe('App renders (quit)', () => {
  /** A feed that records cancels, so we can prove the run is torn down first. */
  const quitFeed = (cancels: number[]): Feed => ({
    subscribe() {
      return () => {}
    },
    run() {},
    respond() {},
    cancel() {
      cancels.push(1)
    },
    queue() {},
  })

  /** A harness that swaps the real exit for a spy (the `onQuit` test seam). */
  const renderApp = () => {
    const cancels: number[] = []
    const quits: number[] = []
    const r = render(<App feed={quitFeed(cancels)} onQuit={() => quits.push(1)} />)
    return { ...r, cancels, quits }
  }

  it('ctrl+c quits: the kernel is cancelled, then the app leaves exactly once', async () => {
    const { stdin, unmount, cancels, quits } = renderApp()
    stdin.write('\x03') // ctrl+c
    await new Promise((r) => setTimeout(r, 40))
    unmount()
    expect(quits).toHaveLength(1)
    // The teardown aborts a running kernel BEFORE exiting — not a bare exit.
    expect(cancels).toHaveLength(1)
  })

  it('/quit is offered by the dropdown and enter quits through the same path', async () => {
    const { lastFrame, stdin, unmount, cancels, quits } = renderApp()
    stdin.write('/q')
    await new Promise((r) => setTimeout(r, 40))
    expect(lastFrame()).toContain('/quit')
    stdin.write('\r')
    await new Promise((r) => setTimeout(r, 40))
    unmount()
    expect(quits).toHaveLength(1)
    expect(cancels).toHaveLength(1)
  })

  it('ordinary typing never quits, and esc only closes the palette', async () => {
    const { stdin, unmount, cancels, quits } = renderApp()
    stdin.write('/')
    await new Promise((r) => setTimeout(r, 30))
    stdin.write('\x1b') // esc closes the palette (and clears the line)
    await new Promise((r) => setTimeout(r, 30))
    stdin.write('hello')
    await new Promise((r) => setTimeout(r, 20))
    stdin.write('\r')
    await new Promise((r) => setTimeout(r, 40))
    unmount()
    expect(quits).toHaveLength(0)
    expect(cancels).toHaveLength(0)
  })
})

describe('App renders (stream bounded to the viewport)', () => {
  function stubRows(rows: number | undefined, columns?: number): number | undefined {
    // defineProperty (not assignment): a previous stub may have created the
    // property non-writable, and a bare `stdout.rows = x` would throw.
    const prev = (process.stdout as { rows?: number }).rows
    Object.defineProperty(process.stdout, 'rows', { value: rows, configurable: true })
    // The budget (via useTerminalSize) and Ink's layout width must agree, or
    // the topbar-row estimate diverges from reality by a row.
    if (columns !== undefined) {
      Object.defineProperty(process.stdout, 'columns', { value: columns, configurable: true })
    }
    return prev
  }

  it('clips a tall response so the pinned input row stays visible', async () => {
    // Harness lays out at 100 columns — pin the budget to the same width.
    const prev = stubRows(20, 100)
    try {
      const tallFeed: Feed = {
        subscribe(cb) {
          // One open block + one multi-line text block taller than the window.
          cb({ type: 'block', block: { kind: 'open', label: 'agent' } })
          const lines = Array.from({ length: 30 }, (_, i) => `line-${i}`)
          cb({ type: 'block', block: { kind: 'text', text: lines.join('\n') } })
          cb({ type: 'state', state: 'done' })
          return () => {}
        },
        run() {},
        respond() {},
        cancel() {},
        queue() {},
      }
      const { lastFrame, unmount } = render(<App feed={tallFeed} />)
      await new Promise((r) => setTimeout(r, 30))
      const frame = lastFrame()
      unmount()
      // The footer (input + shortcuts) must not be squeezed off by the tall block.
      expect(frame).toContain('enter send')
      // Newest content is anchored; the oldest line is clipped out.
      expect(frame).toContain('line-29')
      expect(frame).not.toContain('line-0')
      expect(frame).not.toContain('line-15')
    } finally {
      stubRows(prev)
    }
  })

  it('keeps air above and below the stream: it never runs flush into the chrome', async () => {
    const prev = stubRows(20)
    try {
      const tallFeed: Feed = {
        subscribe(cb) {
          cb({ type: 'block', block: { kind: 'open', label: 'agent' } })
          const lines = Array.from({ length: 30 }, (_, i) => `line-${i}`)
          cb({ type: 'block', block: { kind: 'text', text: lines.join('\n') } })
          cb({ type: 'state', state: 'done' })
          return () => {}
        },
        run() {},
        respond() {},
        cancel() {},
        queue() {},
      }
      const { lastFrame, unmount } = render(<App feed={tallFeed} />)
      await new Promise((r) => setTimeout(r, 30))
      const rows = (lastFrame() ?? '')
        // eslint-disable-next-line no-control-regex
        .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '')
        .split('\n')
      unmount()
      // Exactly the terminal height — the frame never overflows into scrollback.
      expect(rows).toHaveLength(20)
      const top = rows.findIndex((r) => r.startsWith('╭'))
      const bot = rows.findIndex((r) => r.startsWith('╰'))
      // The body frame brackets the stream: its top rule separates it from the
      // chip row, its bottom rule from the footer. Leading gaps are body rows
      // too, so the frame may open or close on one.
      expect(top).toBeGreaterThan(0)
      expect(rows[top + 1]!.startsWith('│')).toBe(true)
      expect(bot).toBeGreaterThan(top)
      expect(rows[bot - 1]!.startsWith('│')).toBe(true)
      // Footer pinned below the frame: status second-to-last, input last.
      expect(rows[rows.length - 2]).toContain('enter send')
      expect(rows[rows.length - 1]).toContain('❯')
    } finally {
      stubRows(prev)
    }
  })

  it('the body gutters are structural rows, so height pressure cannot eat them', async () => {
    // A tight 10-row frame. Yoga compresses flexible children under that
    // pressure — and with a fractional height Ink then paints every OTHER row —
    // which is how the bottom gutter vanished while the top one survived. The
    // gutters and the chrome are `flexShrink={0}` rows now, so the air (and the
    // pinned input) stay put. `columns` is pinned to this harness's real layout
    // width so the App's budget and Ink's wrapping agree exactly.
    const prevCols = (process.stdout as { columns?: number }).columns
    const prevRows = stubRows(10, 100)
    try {
      const tallFeed: Feed = {
        subscribe(cb) {
          cb({ type: 'block', block: { kind: 'open', label: 'agent' } })
          const lines = Array.from({ length: 30 }, (_, i) => `line-${i}`)
          cb({ type: 'block', block: { kind: 'text', text: lines.join('\n') } })
          cb({ type: 'state', state: 'done' })
          return () => {}
        },
        run() {},
        respond() {},
        cancel() {},
        queue() {},
      }
      const { lastFrame, unmount } = render(<App feed={tallFeed} />)
      await new Promise((r) => setTimeout(r, 30))
      const rows = (lastFrame() ?? '')
        // eslint-disable-next-line no-control-regex
        .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '')
        .split('\n')
      unmount()
      expect(rows).toHaveLength(10)
      const top = rows.findIndex((r) => r.startsWith('╭'))
      const bot = rows.findIndex((r) => r.startsWith('╰'))
      // The frame rules are structural rows: height pressure cannot eat them.
      expect(top).toBeGreaterThan(0)
      expect(rows[top + 1]!.startsWith('│')).toBe(true)
      expect(rows[bot - 1]!.startsWith('│')).toBe(true)
      expect(rows[rows.length - 1]).toContain('❯')
    } finally {
      stubRows(prevRows, prevCols)
    }
  })

  it('the body frame brackets the stream at a real wide terminal (135 columns)', async () => {
    // The testing harness lays out at a hardcoded 100 columns, so the wide-
    // terminal budget path (topbar 2 rows) can only be exercised by pinning
    // the layout width explicitly with an outer Box.
    const prev = stubRows(20, 135)
    try {
      const tallFeed: Feed = {
        subscribe(cb) {
          cb({ type: 'block', block: { kind: 'open', label: 'agent' } })
          const lines = Array.from({ length: 30 }, (_, i) => `line-${i}`)
          cb({ type: 'block', block: { kind: 'text', text: lines.join('\n') } })
          cb({ type: 'state', state: 'done' })
          return () => {}
        },
        run() {},
        respond() {},
        cancel() {},
        queue() {},
      }
      const { lastFrame, unmount } = render(
        <Box width={135}>
          <App feed={tallFeed} />
        </Box>,
      )
      await new Promise((r) => setTimeout(r, 30))
      const rows = (lastFrame() ?? '')
        // eslint-disable-next-line no-control-regex
        .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '')
        .split('\n')
      unmount()
      expect(rows).toHaveLength(20)
      const top = rows.findIndex((r) => r.startsWith('╭'))
      const bot = rows.findIndex((r) => r.startsWith('╰'))
      const firstBody = rows.findIndex((r) => r.includes('line-'))
      const status = rows.findIndex((r) => r.includes('enter send'))
      // Frame rules hug the body; footer and input pinned below.
      expect(top).toBe(1) // topbar = ONE merged status row at ≥120 columns
      expect(rows[top + 1]!.startsWith('│')).toBe(true)
      // The stream starts on the frame's first interior row — a leading gap at
      // the clip boundary is the only row that may precede it.
      expect(firstBody).toBeLessThanOrEqual(top + 2)
      expect(bot).toBe(rows.map((r) => r.startsWith('│')).lastIndexOf(true) + 1)
      expect(status).toBe(bot + 1)
      expect(rows[rows.length - 1]).toContain('❯')
    } finally {
      stubRows(prev)
    }
  })

  it('bounds to the visible window even when .rows reports a huge buffer', async () => {
    const gws = (process.stdout as { getWindowSize?: () => [number, number] }).getWindowSize
    const prev = stubRows(9001) // scrollback-buffer height (huge, Windows console)
    ;(process.stdout as { getWindowSize?: () => [number, number] }).getWindowSize = () => [100, 18]
    try {
      const tallFeed: Feed = {
        subscribe(cb) {
          cb({ type: 'block', block: { kind: 'open', label: 'agent' } })
          const lines = Array.from({ length: 40 }, (_, i) => `line-${i}`)
          cb({ type: 'block', block: { kind: 'text', text: lines.join('\n') } })
          cb({ type: 'state', state: 'done' })
          return () => {}
        },
        run() {},
        respond() {},
        cancel() {},
        queue() {},
      }
      const { lastFrame, unmount } = render(<App feed={tallFeed} />)
      await new Promise((r) => setTimeout(r, 30))
      const frame = lastFrame()
      unmount()
      // The window height (18) bounds it, NOT the buffer (9001): the pinned input
      // row stays visible and the oldest lines are clipped away.
      expect(frame).toContain('enter send')
      expect(frame).toContain('❯')
      expect(frame).not.toContain('line-0')
    } finally {
      stubRows(prev)
      ;(process.stdout as { getWindowSize?: () => [number, number] }).getWindowSize = gws
    }
  })

  it('a CJK-heavy long response stays bounded: wrapped rows consume budget too', async () => {
    const gws = (process.stdout as { getWindowSize?: () => [number, number] }).getWindowSize
    const prev = stubRows(9001)
    ;(process.stdout as { getWindowSize?: () => [number, number] }).getWindowSize = () => [80, 18]
    try {
      const cjkFeed: Feed = {
        subscribe(cb) {
          cb({ type: 'block', block: { kind: 'open', label: 'agent' } })
          // 30 lines of 38 CJK chars + marker: display width 78 > 74 content
          // columns → each folds into 2 visual rows (60 rows total). Legacy
          // per-line math called this 30 rows and overflowed the 18-row window,
          // painting the response over the pinned input row.
          const lines = Array.from({ length: 30 }, (_, i) => `汉`.repeat(38) + `L${i}`)
          cb({ type: 'block', block: { kind: 'text', text: lines.join('\n') } })
          cb({ type: 'state', state: 'done' })
          return () => {}
        },
        run() {},
        respond() {},
        cancel() {},
        queue() {},
      }
      const { lastFrame, unmount } = render(<App feed={cjkFeed} />)
      await new Promise((r) => setTimeout(r, 30))
      const frame = lastFrame()
      unmount()
      // Footer intact, newest content anchored, oldest wrapped rows clipped.
      expect(frame).toContain('enter send')
      expect(frame).toContain('L29')
      expect(frame).not.toContain('L0')
    } finally {
      stubRows(prev)
      ;(process.stdout as { getWindowSize?: () => [number, number] }).getWindowSize = gws
    }
  })
})

describe('readTerminalSize (passive size source)', () => {
  it('prefers the visible window over the buffer-height rows/columns', () => {
    // Windows consoles report the scrollback buffer in `.rows`; the window is the
    // real usable size, so it must win.
    expect(readTerminalSize({ getWindowSize: () => [80, 18], rows: 9001 })).toEqual({
      columns: 80,
      rows: 18,
    })
  })

  it('falls back to .rows/.columns when getWindowSize is unavailable', () => {
    expect(readTerminalSize({ rows: 24, columns: 100 })).toEqual({ columns: 100, rows: 24 })
  })

  it('returns undefined (unbounded) when no positive size is reported', () => {
    expect(readTerminalSize({ rows: 0, columns: 0 })).toEqual({
      columns: undefined,
      rows: undefined,
    })
    expect(readTerminalSize({})).toEqual({ columns: undefined, rows: undefined })
  })
})
