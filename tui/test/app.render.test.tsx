import { describe, expect, it } from 'vitest'
import { render } from 'ink-testing-library'
import { App, readTerminalRows } from '../src/app.js'
import type { Feed } from '../src/feed/feed.js'
import type { AgentEvent } from '../src/feed/events.js'

describe('App renders (design board chrome + stream)', () => {
  it('empty first-run shows the shell chrome + new-conversation template (no demo splash)', () => {
    const { lastFrame } = render(<App />)
    const frame = lastFrame()
    // The shell chrome still frames the idle state.
    expect(frame).toContain('branch')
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

  it('/plugins opens the registry overlay (empty registry in a real run)', async () => {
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
    // With no demo plugin any real run has no plugins mounted.
    expect(frame).toContain('(no plugins mounted)')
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

  it('a running turn shows the live ╰─◈─ working bottom marker', async () => {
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
    const shown = await waitFrame(lastFrame, '╰─◈─')
    const frame = stripAnsi(lastFrame())
    unmount()
    expect(shown).toBe(true)
    expect(frame).toContain('working')
  })

  it('a done turn closes symmetrically on ╰─◈─ done', async () => {
    const testFeed: Feed = {
      subscribe(cb) {
        cb({ type: 'block', block: { kind: 'open', label: 'agent' } })
        cb({ type: 'block', block: { kind: 'text', text: 'ok' } })
        cb({ type: 'block', block: { kind: 'close' } })
        cb({ type: 'state', state: 'done' })
        return () => {}
      },
      run() {},
      respond() {},
      cancel() {},
      queue() {},
    }
    const { lastFrame, unmount } = render(<App feed={testFeed} />)
    const shown = await waitFrame(lastFrame, '╰─◈─ done')
    const frame = stripAnsi(lastFrame())
    unmount()
    expect(shown).toBe(true)
    expect(frame).not.toContain('working')
  })
})

describe('App renders (stream bounded to the viewport)', () => {
  function stubRows(rows: number | undefined): number | undefined {
    const prev = (process.stdout as { rows?: number }).rows
    ;(process.stdout as { rows?: number }).rows = rows
    return prev
  }

  it('clips a tall response so the pinned input row stays visible', async () => {
    const prev = stubRows(20)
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
})

describe('readTerminalRows', () => {
  it('prefers the visible window height over the buffer-height rows', () => {
    // Windows consoles report the scrollback buffer in `.rows`; the window is the
    // real usable height, so it must win.
    expect(readTerminalRows({ getWindowSize: () => [80, 18], rows: 9001 })).toBe(18)
  })

  it('falls back to .rows when getWindowSize is unavailable', () => {
    expect(readTerminalRows({ rows: 24 })).toBe(24)
  })

  it('returns undefined (unbounded) when no positive height is reported', () => {
    expect(readTerminalRows({ rows: 0 })).toBeUndefined()
    expect(readTerminalRows({})).toBeUndefined()
  })
})
