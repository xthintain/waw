import { describe, expect, it } from 'vitest'
import { render } from 'ink-testing-library'
import { App } from '../src/app.js'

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
