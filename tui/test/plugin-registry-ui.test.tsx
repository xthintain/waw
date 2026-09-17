/**
 * The `/plugins` registry shows the WHOLE ecosystem, not just the plugins that
 * happen to draw something.
 *
 * Design board 06 is explicit: its list has `defect` (three slots, two pids),
 * `mcp-browser` (one slot), and `mcp-llm` — which occupies NO slot at all, yet
 * still appears, with lifecycle `error` and `—` for its slots. A tool-only
 * plugin is a first-class citizen of that screen: it is the kind a user most
 * needs to see, because a tool plugin that failed is invisible everywhere else.
 *
 * So the registry is one screen with two sections — UI plugins (a mounted
 * surface, with its slots and pids) and tool servers (no surface, but a
 * transport, a state and a tool count) — and it can act on the servers.
 */
import { describe, expect, it } from 'vitest'
import { render } from 'ink-testing-library'
import { createElement } from 'react'
import { PluginRegistry } from '../src/plugin/PluginRegistry.js'
import type { ServerRow } from '../src/plugin/model.js'
import type { MountedUI } from '../src/plugin/model.js'

const ui = (over: Partial<MountedUI> = {}): MountedUI => ({
  uiId: 'defect',
  plugin: 'defect',
  title: 'defect · inbox',
  slot: 'panel',
  edge: 'right',
  lifecycle: 'active',
  pids: [4213, 4214],
  ...over,
})

const srv = (over: Partial<ServerRow> = {}): ServerRow => ({
  id: 'mcp-llm',
  name: 'mcp-llm',
  transport: 'stdio',
  state: 'error',
  toolCount: 0,
  pids: [],
  enabled: true,
  origin: 'local',
  ...over,
})

const draw = (props: Parameters<typeof PluginRegistry>[0]) =>
  render(createElement(PluginRegistry, props)).lastFrame() ?? ''

describe('the registry separates the two kinds of plugin', () => {
  it('lists tool servers even when nothing has mounted a UI', () => {
    // The board's `mcp-llm` case: no slot, still listed.
    const frame = draw({ plugins: {}, servers: [srv()], cursor: 0 })
    expect(frame).toContain('mcp-llm')
    expect(frame).toContain('error')
  })

  it('shows both sections when both kinds exist', () => {
    const frame = draw({ plugins: { defect: ui() }, servers: [srv()], cursor: 0 })
    expect(frame).toContain('defect')
    expect(frame).toContain('mcp-llm')
  })

  it('shows a server with no UI as occupying no slot', () => {
    const frame = draw({ plugins: {}, servers: [srv()], cursor: 0 })
    // Board 06 renders `—` for a plugin that claims no slot.
    expect(frame).toContain('—')
  })
})

describe('what a server row reports', () => {
  it('shows the transport and the tool count once it has connected', () => {
    const frame = draw({
      plugins: {},
      servers: [srv({ id: 'weather', name: 'weather', state: 'active', toolCount: 3 })],
      cursor: 0,
    })
    expect(frame).toContain('stdio')
    expect(frame).toContain('3')
  })

  it('marks a disabled server so a parked plugin is not read as broken', () => {
    // Disabled and failed look identical otherwise, and they need opposite
    // responses: one is switched off on purpose, the other needs fixing.
    const frame = draw({
      plugins: {},
      servers: [srv({ id: 'parked', name: 'parked', state: 'idle', enabled: false })],
      cursor: 0,
    })
    expect(frame).toMatch(/off|disabled/i)
  })

  it('shows why a server failed', () => {
    const frame = draw({
      plugins: {},
      servers: [srv({ id: 'broken', name: 'broken', error: 'spawn ENOENT' })],
      cursor: 0,
    })
    expect(frame).toContain('spawn ENOENT')
  })
})

describe('a config-declared server is marked as not removable', () => {
  it('hints that it comes from config', () => {
    // The registry refuses to delete it, so it must not look deletable.
    const frame = draw({
      plugins: {},
      servers: [srv({ id: 'from-config', name: 'from-config', origin: 'config' })],
      cursor: 0,
    })
    expect(frame).toMatch(/config/i)
  })
})

describe('the empty state distinguishes the two cases', () => {
  it('says the ecosystem is empty when there is nothing at all', () => {
    const frame = draw({ plugins: {}, servers: [], cursor: 0 })
    expect(frame).toMatch(/no plugins/i)
  })

  it('says only that no UI is mounted when servers exist', () => {
    // Otherwise a registry full of tool servers would claim to be empty.
    const frame = draw({ plugins: {}, servers: [srv()], cursor: 0 })
    expect(frame).not.toMatch(/no plugins/i)
  })
})

describe('the cursor is one list over two sections', () => {
  it('marks the server row when the cursor has walked past the UI plugins', () => {
    // The order the cursor walks and the order the screen draws must be the SAME
    // order: if the component computed its own, the marker would sit on the row
    // above and `d` would act on a row the user never highlighted.
    const frame = draw({ plugins: { defect: ui() }, servers: [srv({ id: 'b' })], cursor: 1 })
    const lines = frame.split('\n')
    const marked = lines.find((l) => l.includes('›'))
    expect(marked).toContain('mcp-llm')
    expect(marked).not.toContain('defect')
  })
})

describe('a refusal is shown, not swallowed', () => {
  it('prints the reason under the list', () => {
    // The whole point of refusing in the reducer is that the user finds out WHY
    // the key did nothing; a notice nobody renders is the silent no-op again.
    const frame = draw({
      plugins: {},
      servers: [srv()],
      cursor: 0,
      notice: '"mcp-llm" is declared in your config file — disable it instead',
    })
    expect(frame).toMatch(/declared in your config file/)
  })
})
