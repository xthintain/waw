import { describe, expect, it } from 'vitest'
import { captureSessionConfig, parsePanes, parseSessionConfig } from './session-config.js'

const view = {
  model: 'deepseek-ai/DeepSeek-V4-Flash-0731',
  reasoningEffort: 'medium' as const,
  contextTokens: 128_000,
  chipOrder: ['model', 'reasoning', 'ctx'],
  panes: [{ id: 'tools', title: 'tools' as string, edge: 'right' as const }],
}

describe('session-config — capture', () => {
  it('snapshots the view without aliasing its arrays', () => {
    const cfg = captureSessionConfig(view)
    expect(cfg).toEqual(view)
    // A later reducer update must not mutate what was (about to be) written.
    expect(cfg.chipOrder).not.toBe(view.chipOrder)
    expect(cfg.panes).not.toBe(view.panes)
    expect(cfg.panes[0]).not.toBe(view.panes[0])
  })

  it('holds ONLY restorable, non-secret fields', () => {
    // The app config can carry an apiKey; a session file must never inherit it.
    // Pinning the exact key set makes any future addition a deliberate choice.
    expect(Object.keys(captureSessionConfig(view)).sort()).toEqual([
      'chipOrder',
      'contextTokens',
      'model',
      'panes',
      'reasoningEffort',
    ])
    expect(JSON.stringify(captureSessionConfig(view))).not.toMatch(/apiKey|baseUrl|key/i)
  })
})

describe('session-config — parse (untrusted input)', () => {
  it('round-trips a captured snapshot', () => {
    expect(parseSessionConfig(captureSessionConfig(view))).toEqual(view)
  })

  it('falls back field by field instead of throwing', () => {
    expect(
      parseSessionConfig({
        model: 42,
        reasoningEffort: 'ultra',
        contextTokens: -1,
        chipOrder: ['model', 7, null],
        panes: [{ id: 'tools' }, 'nope', { nope: true }],
      }),
    ).toEqual({
      model: '',
      reasoningEffort: 'off',
      contextTokens: 0,
      chipOrder: ['model'],
      // `{id:'tools'}` has no string title, so it is not a usable pane.
      panes: [],
    })
  })

  it('returns null when there is no snapshot at all', () => {
    expect(parseSessionConfig(undefined)).toBeNull()
    expect(parseSessionConfig(null)).toBeNull()
    expect(parseSessionConfig('config')).toBeNull()
  })

  it('distinguishes an invalid pane list from an empty one', () => {
    expect(parsePanes(undefined)).toBeNull()
    expect(parsePanes({})).toBeNull()
    expect(parsePanes([])).toEqual([])
    // A malformed pane is dropped, a valid one keeps its edge.
    expect(
      parsePanes([
        { id: 'a', title: 'A', edge: 'bottom' },
        { id: 'b', title: 'B', edge: 'top' },
      ]),
    ).toEqual([
      { id: 'a', title: 'A', edge: 'bottom' },
      { id: 'b', title: 'B' },
    ])
  })
})
