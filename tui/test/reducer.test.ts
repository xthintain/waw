import { describe, expect, it } from 'vitest'
import { appReducer, initialState } from '../src/ui-state/reducer.js'
import { PLUGIN_REGISTRY_UI } from '../src/plugin/model.js'
import type { MountedUI } from '../src/plugin/model.js'

const ui = (over: Partial<MountedUI> = {}): MountedUI => ({
  uiId: 'defect.scan',
  plugin: 'defect',
  title: 'scan · defect',
  slot: 'overlay',
  lifecycle: 'active',
  pids: [4213, 4214],
  ...over,
})

describe('appReducer', () => {
  it('append pushes a block', () => {
    const s = appReducer(initialState(), { type: 'append', block: { kind: 'text', text: 'hi' } })
    expect(s.blocks).toHaveLength(1)
    expect(s.blocks[0]).toMatchObject({ kind: 'text', text: 'hi' })
  })

  it('append coalesces consecutive text chunks into one growing paragraph', () => {
    let s = appReducer(initialState(), { type: 'append', block: { kind: 'text', text: 'hello' } })
    s = appReducer(s, { type: 'append', block: { kind: 'text', text: ' world' } })
    s = appReducer(s, { type: 'append', block: { kind: 'text', text: '!' } })
    expect(s.blocks).toHaveLength(1)
    expect(s.blocks[0]).toMatchObject({ kind: 'text', text: 'hello world!' })
  })

  it('append does not coalesce across a non-text boundary (tool/thinking)', () => {
    let s = appReducer(initialState(), { type: 'append', block: { kind: 'text', text: 'hello' } })
    s = appReducer(s, { type: 'append', block: { kind: 'tool', name: 'x', status: 'run' } })
    s = appReducer(s, { type: 'append', block: { kind: 'text', text: 'there' } })
    expect(s.blocks).toHaveLength(3)
    expect(s.blocks[0]).toMatchObject({ text: 'hello' })
    expect(s.blocks[2]).toMatchObject({ text: 'there' })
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

  it('a submit while a turn is running appends the queued-note meta block', () => {
    let s = appReducer(initialState(), { type: 'setInput', value: 'first' })
    s = appReducer(s, { type: 'submit' })
    // agentState is now 'run'; sending again queues the message instead of
    // dropping it (regression: the second prompt was silently lost).
    s = appReducer({ ...s, input: 'second' }, { type: 'submit' })
    expect(s.blocks).toHaveLength(3)
    expect(s.blocks[1]).toMatchObject({ kind: 'user', text: 'second' })
    expect(s.blocks[2]).toMatchObject({ kind: 'meta' })
    expect(s.blocks[2]).toMatchObject({ text: expect.stringContaining('已加入运行队列') })
    expect(s.agentState).toBe('run')
  })
})

describe('appReducer — runtime starts at the first message', () => {
  it('is null (not counting) before any conversation', () => {
    expect(initialState().startedAt).toBeNull()
  })

  it('stamps the first submit and keeps it on later sends', () => {
    let s = appReducer(initialState(), { type: 'setInput', value: 'hi' })
    s = appReducer(s, { type: 'submit' })
    const t1 = s.startedAt
    expect(typeof t1).toBe('number')
    // A later message keeps the same conversation start.
    s = appReducer({ ...s, input: 'again' }, { type: 'submit' })
    expect(s.startedAt).toBe(t1)
  })

  it('clear and new reset the runtime to null', () => {
    let s = appReducer(initialState(), { type: 'setInput', value: 'hi' })
    s = appReducer(s, { type: 'submit' })
    expect(s.startedAt).not.toBeNull()
    expect(appReducer(s, { type: 'runCommand', name: 'clear' }).startedAt).toBeNull()
    expect(appReducer(s, { type: 'runCommand', name: 'new' }).startedAt).toBeNull()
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

  it('/clear empties the viewport and returns the agent to idle', () => {
    let s = appReducer(initialState(), { type: 'append', block: { kind: 'text', text: 'x' } })
    s = appReducer(s, { type: 'runCommand', name: 'clear' })
    expect(s.blocks).toHaveLength(0)
    expect(s.agentState).toBe('idle')
  })

  it('/resume emits a recent-sessions meta block and a text hint', () => {
    const s = appReducer(initialState(), { type: 'runCommand', name: 'resume' })
    expect(s.agentState).toBe('done')
    expect(s.blocks[0]).toMatchObject({ kind: 'meta', text: 'recent sessions' })
    expect(s.blocks[1]).toMatchObject({
      kind: 'text',
      text: '/resume <id> to restore a session (see ~/.waw/tui/sessions)',
    })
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

describe('appReducer — plugin mount/status/unmount', () => {
  it('pluginMount of a panel docks a pane', () => {
    const s = appReducer(initialState(), {
      type: 'pluginMount',
      ui: ui({ uiId: 'defect.inbox', slot: 'panel', edge: 'right', title: 'defect · inbox' }),
    })
    expect(s.plugins['defect.inbox']?.slot).toBe('panel')
    expect(s.layout.panes).toContainEqual({
      id: 'defect.inbox',
      title: 'defect · inbox',
      edge: 'right',
    })
  })

  it('pluginMount of a topbar shows the widget by default (overlay stays closed)', () => {
    const s = appReducer(initialState(), {
      type: 'pluginMount',
      ui: ui({ uiId: 'defect.watch', slot: 'topbar' }),
    })
    expect(s.topbarOn['defect.watch']).toBe(true)
    expect(s.overlay).toBeNull()
  })

  it('pluginStatus updates lifecycle and pids', () => {
    let s = appReducer(initialState(), { type: 'pluginMount', ui: ui() })
    s = appReducer(s, { type: 'pluginStatus', uiId: 'defect.scan', lifecycle: 'done', pids: [] })
    expect(s.plugins['defect.scan']?.lifecycle).toBe('done')
    expect(s.plugins['defect.scan']?.pids).toEqual([])
  })

  it('pluginUnmount removes the plugin, its pane, and closes an open overlay', () => {
    let s = appReducer(initialState(), {
      type: 'pluginMount',
      ui: ui({ uiId: 'defect.inbox', slot: 'panel', edge: 'right' }),
    })
    s = appReducer(s, { type: 'pluginOpen', uiId: 'defect.inbox' }) // dock selects
    s = appReducer(s, { type: 'pluginUnmount', uiId: 'defect.inbox' })
    expect(s.plugins['defect.inbox']).toBeUndefined()
    expect(s.layout.panes.some((p) => p.id === 'defect.inbox')).toBe(false)
    expect(s.overlay).toBeNull()
  })
})

describe('appReducer — plugin open/close/toggle', () => {
  it('pluginOpen on an overlay sets overlay; pluginClose clears it', () => {
    let s = appReducer(initialState(), { type: 'pluginMount', ui: ui() })
    s = appReducer(s, { type: 'pluginOpen', uiId: 'defect.scan' })
    expect(s.overlay).toBe('defect.scan')
    s = appReducer(s, { type: 'pluginClose', uiId: 'defect.scan' })
    expect(s.overlay).toBeNull()
  })

  it('pluginToggle opens then closes an overlay', () => {
    let s = appReducer(initialState(), { type: 'pluginMount', ui: ui() })
    s = appReducer(s, { type: 'pluginToggle', uiId: 'defect.scan' })
    expect(s.overlay).toBe('defect.scan')
    s = appReducer(s, { type: 'pluginToggle', uiId: 'defect.scan' })
    expect(s.overlay).toBeNull()
  })

  it('pluginToggle on a topbar flips the visibility', () => {
    let s = appReducer(initialState(), {
      type: 'pluginMount',
      ui: ui({ uiId: 'defect.watch', slot: 'topbar' }),
    })
    expect(s.topbarOn['defect.watch']).toBe(true)
    s = appReducer(s, { type: 'pluginToggle', uiId: 'defect.watch' })
    expect(s.topbarOn['defect.watch']).toBe(false)
  })

  it('pluginToggle with no plugin is a no-op', () => {
    const s = appReducer(initialState(), { type: 'pluginToggle', uiId: 'nope' })
    expect(s.overlay).toBeNull()
    expect(s.plugins['nope']).toBeUndefined()
  })
})

describe('appReducer — hitl', () => {
  it('initialState has no pending hitl', () => {
    const s = initialState()
    expect(s.hitl).toBeNull()
  })

  it('setHitl records the question', () => {
    const s = appReducer(initialState(), {
      type: 'setHitl',
      hitl: { id: 'q1', prompt: 'approve?', suggest: 'yes' },
    })
    expect(s.hitl).toEqual({ id: 'q1', prompt: 'approve?', suggest: 'yes' })
  })

  it('clearHitl clears only the matching pending question', () => {
    let s = appReducer(initialState(), {
      type: 'setHitl',
      hitl: { id: 'q1', prompt: 'approve?' },
    })
    s = appReducer(s, { type: 'clearHitl', id: 'other' })
    expect(s.hitl).toEqual({ id: 'q1', prompt: 'approve?', suggest: undefined })
    s = appReducer(s, { type: 'clearHitl', id: 'q1' })
    expect(s.hitl).toBeNull()
  })

  it('clearHitl with no pending question is a no-op', () => {
    const s = appReducer(initialState(), { type: 'clearHitl', id: 'q1' })
    expect(s.hitl).toBeNull()
  })
})

describe('appReducer — /plugins registry', () => {
  it('/plugins opens the registry overlay', () => {
    const s = appReducer(initialState(), { type: 'runCommand', name: 'plugins' })
    expect(s.overlay).toBe(PLUGIN_REGISTRY_UI)
  })

  it('registryEnter opens the focused UI and closes the registry', () => {
    let s = appReducer(initialState(), { type: 'pluginMount', ui: ui() })
    s = appReducer(s, { type: 'runCommand', name: 'plugins' })
    s = appReducer(s, { type: 'registryEnter' })
    expect(s.overlay).toBe('defect.scan')
    expect(s.overlay).not.toBe(PLUGIN_REGISTRY_UI)
  })

  it('registryMove navigates and clamps', () => {
    let s = appReducer(initialState(), { type: 'pluginMount', ui: ui() })
    s = appReducer(s, { type: 'runCommand', name: 'plugins' })
    s = appReducer(s, { type: 'registryMove', dir: 1 })
    expect(s.registryCursor).toBe(0) // only one plugin, clamped
  })
})
