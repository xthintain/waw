/**
 * The `/tools` inventory must describe THIS session, not a demo.
 *
 * It used to be a hard-coded array: `mcp-context7`, `mcp-browser`, `mcp-code`,
 * `mcp-llm` and a set of built-ins (`shell::ls`, `web::search`, …) that the TUI
 * does not even have — the browser one shown as `loaded`. So the two screens
 * that describe the same ecosystem disagreed: `/plugins` read the live hub while
 * `/tools` read a fiction, and the fiction was the one with a "loaded" pill on a
 * plugin that does not exist.
 *
 * The inventory is now BUILT from the live sources, and these tests pin the
 * build: the real registered tools, the real servers, and the readiness that
 * each one is actually in. The demo names must not survive anywhere.
 */
import { describe, expect, it } from 'vitest'
import { buildToolInventory, filterTools } from '../src/input/toolIndex.js'
import type { ServerRow } from '../src/plugin/model.js'

const srv = (over: Partial<ServerRow> = {}): ServerRow => ({
  id: 'weather',
  name: 'weather',
  transport: 'stdio',
  state: 'idle',
  toolCount: 0,
  pids: [],
  enabled: true,
  origin: 'local',
  ...over,
})

const builtin = (name: string, description = 'does a thing') => ({ name, description })

describe('the inventory is built from what the session actually has', () => {
  it('lists the registered built-ins as available', () => {
    const items = buildToolInventory({
      tools: [builtin('shell-exec'), builtin('echo')],
      servers: [],
    })
    expect(items.map((i) => i.name)).toEqual(['shell-exec', 'echo'])
    expect(items.every((i) => i.kind === 'tool')).toBe(true)
    // Registered means the model is advertised it, so it is callable.
    expect(items.every((i) => i.state === 'loaded')).toBe(true)
  })

  it('lists the ecosystem’s servers, with the state they are really in', () => {
    const items = buildToolInventory({
      tools: [],
      servers: [
        srv({ state: 'active', toolCount: 2 }),
        srv({ id: 'broken', name: 'broken', state: 'error' }),
      ],
    })
    expect(items.map((i) => i.kind)).toEqual(['mcp', 'mcp'])
    expect(items[0]).toMatchObject({ name: 'weather', state: 'loaded' })
    expect(items[0]!.desc).toContain('2 tools')
    expect(items[1]).toMatchObject({ name: 'broken', state: 'error' })
  })

  it('reads a switched-off server as parked, not as broken', () => {
    // The registry draws the same distinction: disabled is a decision, error is
    // a fault, and they need opposite responses from the user.
    const items = buildToolInventory({
      tools: [],
      servers: [srv({ enabled: false, state: 'active' })],
    })
    expect(items[0]).toMatchObject({ state: 'idle' })
    expect(items[0]!.desc).toMatch(/off/)
  })

  it('says nothing at all when the session has nothing', () => {
    expect(buildToolInventory({ tools: [], servers: [] })).toEqual([])
  })

  it('never invents an entry that no source reported', () => {
    // The regression, stated as a test: the demo list had four MCP plugins and
    // six built-ins that never existed in this program.
    const items = buildToolInventory({ tools: [builtin('echo')], servers: [] })
    const names = items.map((i) => i.name).join(' ')
    for (const fiction of ['mcp-context7', 'mcp-browser', 'mcp-code', 'mcp-llm', 'web::search'])
      expect(names).not.toContain(fiction)
  })
})

describe('filtering the inventory', () => {
  const items = buildToolInventory({
    tools: [builtin('shell-exec', 'run a pwsh command'), builtin('echo', 'repeat text')],
    servers: [srv({ name: 'weather', id: 'weather' })],
  })

  it('matches on the name', () => {
    expect(filterTools(items, 'echo').map((i) => i.name)).toEqual(['echo'])
  })

  it('matches on the description too', () => {
    expect(filterTools(items, 'pwsh').map((i) => i.name)).toEqual(['shell-exec'])
  })

  it('returns everything for an empty query', () => {
    expect(filterTools(items, '  ')).toHaveLength(3)
  })
})
