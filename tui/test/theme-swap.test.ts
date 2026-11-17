/**
 * Switching the palette variant must reach EVERY surface.
 *
 * The bug this pins: three tables (`ToolsShelf`'s kind/state colours, the
 * lifecycle pills and the tool-status badge) read `theme.x` at MODULE LOAD.
 * With one palette that was invisible; with two it meant a light terminal drew
 * the status pill in the dark variant's green while everything around it was
 * dark-on-paper.
 *
 * It is asserted by CALLING the resolvers, not by reading a rendered frame: the
 * test harness's stdout is not a colour terminal, so Ink downgrades the palette
 * and a frame carries no truecolor to inspect. The resolvers are exactly the
 * unit that was wrong.
 */
import { describe, expect, it, afterEach } from 'vitest'
import { setThemeMode, THEME_VARIANTS } from '../src/theme.js'
import { toolStyle } from '../src/stream/tool-icon.js'
import { lifecycleColor } from '../src/plugin/Lifecycle.js'
import { toolColor } from '../src/stream/tool-view.js'
import { buildToolInventory } from '../src/input/toolIndex.js'

const dark = new Set(Object.values(THEME_VARIANTS.dark).map((c) => c.toLowerCase()))
const light = new Set(Object.values(THEME_VARIANTS.light).map((c) => c.toLowerCase()))

/** Every colour these surfaces hand to a `<Text>`, for the variant in force. */
function sampled(): string[] {
  return [
    toolStyle('shell::exec').color,
    toolStyle('misc::echo').color,
    lifecycleColor('boot'),
    lifecycleColor('active'),
    lifecycleColor('done'),
    lifecycleColor('error'),
    toolColor('run'),
    toolColor('done'),
    toolColor('err'),
  ]
}

afterEach(() => setThemeMode('dark'))

describe('the palette swap reaches every surface', () => {
  it('resolves dark-variant colours while dark is in force', () => {
    setThemeMode('dark')
    for (const c of sampled()) expect(dark.has(c.toLowerCase()), c).toBe(true)
  })

  it('resolves light-variant colours after the swap — no import-time capture', () => {
    setThemeMode('light')
    const leaked = sampled().filter((c) => !light.has(c.toLowerCase()))
    expect(leaked, `these still carry the dark variant: ${leaked.join(' ')}`).toEqual([])
  })

  it('keeps the tool inventory independent of the variant it was built under', () => {
    // The shelf's kind/state tables live in the component, but the inventory
    // builder must not bake a colour in either.
    setThemeMode('light')
    const rows = buildToolInventory({
      tools: [{ name: 'shell::exec', description: 'x', source: 'builtin' }],
      servers: [],
    })
    expect(rows.length).toBe(1)
    // No colour is carried on the row at all — the component resolves it.
    expect(JSON.stringify(rows)).not.toMatch(/#[0-9a-f]{6}/i)
  })
})
