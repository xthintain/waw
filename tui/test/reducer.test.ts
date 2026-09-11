import { describe, expect, it } from 'vitest'
import { appReducer, initialState } from '../src/ui-state/reducer.js'

describe('appReducer', () => {
  it('append pushes a block', () => {
    const s = appReducer(initialState(), { type: 'append', block: { kind: 'text', text: 'hi' } })
    expect(s.blocks).toHaveLength(1)
    expect(s.blocks[0]).toMatchObject({ kind: 'text', text: 'hi' })
  })

  it('setAgentState updates the pill', () => {
    const s = appReducer(initialState(), { type: 'setAgentState', state: 'run' })
    expect(s.agentState).toBe('run')
  })

  it('setMetrics merges partial', () => {
    const s = appReducer(initialState(), {
      type: 'setMetrics',
      metrics: { ctxUsed: 96_000, reasoning: 'high' },
    })
    expect(s.metrics.ctxUsed).toBe(96_000)
    expect(s.metrics.reasoning).toBe('high')
    expect(s.metrics.model).toBe('deepseek-ai/DeepSeek-V4-Flash-0731') // unchanged
  })

  it('reset returns to initial empty', () => {
    let s = appReducer(initialState(), { type: 'append', block: { kind: 'text', text: 'x' } })
    s = appReducer(s, { type: 'reset' })
    expect(s.blocks).toHaveLength(0)
    expect(s.agentState).toBe('idle')
  })
})

describe('appReducer — input', () => {
  it('typed / opens the command palette and tracks the filter in the buffer', () => {
    let s = appReducer(initialState(), { type: 'inputChar', ch: '/' })
    expect(s.palette).toEqual({ kind: '/', cursor: 0 })
    s = appReducer(s, { type: 'inputChar', ch: 'c' })
    expect(s.input).toBe('/c')
    expect(s.palette).toEqual({ kind: '/', cursor: 0 })
  })

  it('typed @ opens the file palette', () => {
    const s = appReducer(initialState(), { type: 'inputChar', ch: '@' })
    expect(s.palette).toEqual({ kind: '@', cursor: 0 })
  })

  it('backspace removes the marker and closes the palette', () => {
    let s = appReducer(initialState(), { type: 'inputChar', ch: '/' })
    s = appReducer(s, { type: 'inputBackspace' })
    expect(s.input).toBe('')
    expect(s.palette).toBeNull()
  })

  it('submit appends a user block and clears the buffer', () => {
    let s = appReducer(initialState(), { type: 'setInput', value: 'deploy the app' })
    s = appReducer(s, { type: 'submit' })
    expect(s.blocks).toHaveLength(1)
    expect(s.blocks[0]).toMatchObject({ kind: 'user', text: 'deploy the app' })
    expect(s.input).toBe('')
    expect(s.agentState).toBe('run')
  })

  it('submit with an empty buffer is a no-op', () => {
    const s = appReducer(initialState(), { type: 'submit' })
    expect(s.blocks).toHaveLength(0)
  })
})

describe('appReducer — palette pick', () => {
  it('paletteEnter on / runs the focused command (clear)', () => {
    let s = appReducer(initialState(), { type: 'inputChar', ch: '/' })
    s = appReducer(s, { type: 'inputChar', ch: 'c' }) // filter 'c' → 'clear'
    s = appReducer(s, { type: 'paletteEnter' })
    expect(s.palette).toBeNull()
    expect(s.input).toBe('')
    expect(s.blocks).toHaveLength(0) // clear empties viewport
  })

  it('paletteEnter on @ inserts the file reference into the buffer', () => {
    let s = appReducer(initialState(), { type: 'inputChar', ch: '@' })
    s = appReducer(s, { type: 'setInput', value: '@llm' })
    s = appReducer(s, { type: 'paletteEnter' })
    expect(s.palette).toBeNull()
    expect(s.input.startsWith('@')).toBe(true)
    expect(s.input.length).toBeGreaterThan(1)
    expect(s.cursor).toBe(s.input.length)
  })

  it('paletteMove navigates the list', () => {
    let s = appReducer(initialState(), { type: 'inputChar', ch: '/' })
    s = appReducer(s, { type: 'inputChar', ch: 'r' }) // 'r' → resume
    s = appReducer(s, { type: 'paletteMove', dir: 1 })
    expect(s.palette?.cursor).toBe(1)
  })
})

describe('appReducer — commands', () => {
  it('/new resets to a fresh session', () => {
    let s = appReducer(initialState(), { type: 'append', block: { kind: 'text', text: 'x' } })
    s = appReducer(s, { type: 'runCommand', name: 'new' })
    expect(s.blocks).toHaveLength(0)
    expect(s.agentState).toBe('idle')
    expect(s.metrics.model).toBe('deepseek-ai/DeepSeek-V4-Flash-0731')
  })

  it('/tools docks a right pane', () => {
    const s = appReducer(initialState(), { type: 'runCommand', name: 'tools' })
    expect(s.layout.panes).toContainEqual({ id: 'tools', title: 'tools', edge: 'right' })
  })

  it('/help inserts a help block', () => {
    const s = appReducer(initialState(), { type: 'runCommand', name: 'help' })
    expect(s.blocks.some((b) => b.kind === 'text')).toBe(true)
  })
})

describe('appReducer — layout interaction', () => {
  it('ctrl+l mode on then layoutFocus/moveChip reorders chips', () => {
    let s = appReducer(initialState(), { type: 'layoutMode', on: true })
    s = appReducer(s, { type: 'layoutFocus', dir: 1 })
    expect(s.layoutFocus).toBe(1)
    s = appReducer(s, { type: 'layoutGrab' })
    expect(s.layoutGrabbing).toBe(true)
    s = appReducer(s, { type: 'moveChip', id: s.chipOrder[1]!, dir: -1 })
    // moved the 2nd chip one slot earlier
    expect(s.chipOrder[0]).not.toBe('model')
    s = appReducer(s, { type: 'layoutRelease' })
    expect(s.layoutGrabbing).toBe(false)
  })

  it('layoutGrab requires layout mode', () => {
    const s = appReducer(initialState(), { type: 'layoutGrab' })
    expect(s.layoutGrabbing).toBe(false)
  })
})

describe('appReducer — menu', () => {
  it('menuNav focuses a top menu and menuOpen opens it', () => {
    let s = appReducer(initialState(), { type: 'menuNav', dir: 1 })
    expect(s.menu.active).toBe(0)
    s = appReducer(s, { type: 'menuOpen' })
    expect(s.menu.open).toBe(true)
    expect(s.menu.cursor).toBe(0)
  })

  it('menuPick runs the focused item command and closes the menu', () => {
    let s = appReducer(initialState(), { type: 'menuNav', dir: 1 })
    s = appReducer(s, { type: 'menuOpen' })
    s = appReducer(s, { type: 'menuPick' }) // first File item: New session → new
    expect(s.menu.active).toBeNull()
    expect(s.menu.open).toBe(false)
    expect(s.blocks).toHaveLength(0)
  })
})
