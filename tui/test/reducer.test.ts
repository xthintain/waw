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
