import { beforeEach, describe, expect, it } from 'vitest'
import { clearRegistry, getUI, registerUI, removeUI } from '../src/plugin/registry.js'
import type { PluginUICtx } from '../src/plugin/model.js'

const noopCtx: PluginUICtx = { lifecycle: 'active', pids: [1], close: () => {} }

describe('plugin registry', () => {
  beforeEach(() => clearRegistry())

  it('registers and retrieves a render by uiId', () => {
    const render = () => 'x'
    registerUI('a.ui', render)
    expect(getUI('a.ui')).toBe(render)
  })

  it('removeUI deletes a render', () => {
    registerUI('a.ui', () => 'x')
    removeUI('a.ui')
    expect(getUI('a.ui')).toBeUndefined()
  })

  it('a missing uiId returns undefined (no throw)', () => {
    expect(getUI('nope')).toBeUndefined()
  })

  it('clearRegistry empties the map', () => {
    registerUI('a.ui', () => 'x')
    clearRegistry()
    expect(getUI('a.ui')).toBeUndefined()
  })

  it('a render receives the plugin ctx', () => {
    let seen: PluginUICtx | null = null
    registerUI('a.ui', (ctx) => {
      seen = ctx
      return 'x'
    })
    getUI('a.ui')!(noopCtx)
    expect(seen).toBe(noopCtx)
  })
})
