/**
 * The ctx chip must report what the conversation is USING.
 *
 * It used to print only the window size (`≡ 128k` + an always-empty bar), so
 * the one number a user needs before a compaction — how full their context
 * already is — was missing from the header. The denominator is optional
 * (docs/tui.md: absent `contextTokens` still shows the usage).
 */
import { describe, expect, it } from 'vitest'
import { planTopbar } from '../src/shell/topbar-layout.js'
import { initialState } from '../src/ui-state/reducer.js'
import type { AppState } from '../src/ui-state/reducer.js'

function stateWith(ctxUsed: number, ctxCap: number): AppState {
  const base = initialState()
  return { ...base, metrics: { ...base.metrics, ctxUsed, ctxCap } }
}

const ctxText = (state: AppState): string =>
  planTopbar(undefined, state).cells.find((cell) => cell.key === 'ctx')?.text ?? ''

describe('the ctx chip', () => {
  it('shows used over the window and fills the gauge by ratio', () => {
    // 27.4k of 500k ≈ 5% → one of ten cells.
    expect(ctxText(stateWith(27_400, 500_000))).toBe('≡ 27k/500k ▓░░░░░░░░░')
  })

  it('fills half the bar at half the window', () => {
    expect(ctxText(stateWith(250_000, 500_000))).toBe('≡ 250k/500k ▓▓▓▓▓░░░░░')
  })

  it('never overfills or drops below zero', () => {
    expect(ctxText(stateWith(900_000, 500_000))).toBe('≡ 900k/500k ▓▓▓▓▓▓▓▓▓▓')
    expect(ctxText(stateWith(-5, 500_000))).toBe('≡ 0/500k ░░░░░░░░░░')
  })

  it('shows the usage alone when the provider has no window size', () => {
    expect(ctxText(stateWith(12_300, 0))).toBe('≡ 12k ░░░░░░░░░░')
  })
})
