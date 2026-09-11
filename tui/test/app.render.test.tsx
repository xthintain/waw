import { describe, expect, it } from 'vitest'
import { render } from 'ink-testing-library'
import { App } from '../src/app.js'
import type { Feed } from '../src/feed/feed.js'
import type { AgentEvent } from '../src/feed/events.js'

describe('App renders (design board chrome + stream)', () => {
  it('demo session shows the top framework and a tool marker', () => {
    const { lastFrame } = render(<App demo />)
    const frame = lastFrame()
    expect(frame).toContain('branch')
    expect(frame).toContain('desktop-vscode')
    expect(frame).toContain('model')
    expect(frame).toContain('reasoning')
    expect(frame).toContain('compact')
    expect(frame).toContain('running')
    // the living stream
    expect(frame).toContain('agent')
    expect(frame).toContain('shell::ls')
  })

  it('empty state (demo off) shows the first-run panel with WAW + tips', () => {
    const { lastFrame } = render(<App demo={false} />)
    const frame = lastFrame()
    expect(frame).toContain('WAW')
    expect(frame).toContain('your agent in the terminal')
    expect(frame).toContain('LATEST')
    expect(frame).toContain('TIPS')
  })

  it('typing + enter drives the app — the user prompt appears in the stream', async () => {
    const { lastFrame, stdin, unmount } = render(<App />)
    stdin.write('deploy the gateway')
    stdin.write('\r')
    await new Promise((r) => setImmediate(r))
    const frame = lastFrame()
    unmount()
    expect(frame).toContain('deploy the gateway')
  })
})

/** Poll the rendered frame until `needle` appears (plugin mount/overlay are effect-driven). */
async function waitFrame(frame: () => string, needle: string, ms = 2000): Promise<boolean> {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if (frame().includes(needle)) return true
    await new Promise((r) => setTimeout(r, 10))
  }
  return false
}

describe('App renders (plugin ecosystem)', () => {
  it('demo mounts the defect plugin — the topbar widget shows its lifecycle + pid', async () => {
    const { lastFrame, unmount } = render(<App demo />)
    const ok = await waitFrame(lastFrame, 'defect')
    const frame = lastFrame()
    unmount()
    expect(ok).toBe(true)
    expect(frame).toContain('4213')
    expect(frame).toContain('[active]')
  })

  it('/plugins opens the registry overlay listing the mounted plugin', async () => {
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
    expect(frame).toContain('defect')
  })

  it('registering a panel plugin docks a pane in the layout', async () => {
    const { lastFrame, unmount } = render(<App demo />)
    const ok = await waitFrame(lastFrame, 'defect · inbox')
    const frame = lastFrame()
    unmount()
    // defect.inbox mounts to the right edge as a pane.
    expect(ok).toBe(true)
    expect(frame).toContain('▐')
  })
})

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
    }
    const { lastFrame, stdin, unmount } = render(<App demo feed={testFeed} />)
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
