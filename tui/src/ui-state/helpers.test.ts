import { describe, expect, it } from 'vitest'

import { runCommand } from './helpers.js'
import { initialState } from './initial.js'

describe('runCommand clear', () => {
  it('keeps a running turn running', () => {
    const state = { ...initialState(), agentState: 'run' as const }
    const next = runCommand(state, 'clear')
    expect(next.agentState).toBe('run')
    expect(next.blocks).toEqual([])
    expect(next.runtimeMs).toBe(0)
  })

  it('returns an idle shell to idle', () => {
    const next = runCommand({ ...initialState(), agentState: 'idle' }, 'clear')
    expect(next.agentState).toBe('idle')
  })
})
