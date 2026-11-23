import { describe, expect, it } from 'vitest'
import { AGENT_DAG_MAX_UNITS, normalizeAgentDagConcurrency, parseAgentDagSpec } from './spec.js'

function unit(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { id, prompt: `implement ${id}`, ...extra }
}

function spec(units: unknown[], extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { version: 1, units, ...extra }
}

describe('parseAgentDagSpec', () => {
  it('accepts a valid graph and dedupes dependencies', () => {
    const parsed = parseAgentDagSpec(
      spec([unit('a'), unit('b', { dependsOn: ['a', 'a'], maxAttempts: 9 })]),
    )
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.spec.units.map((row) => row.id)).toEqual(['a', 'b'])
    expect(parsed.spec.units[1]?.dependsOn).toEqual(['a'])
    expect(parsed.spec.units[1]?.maxAttempts).toBe(5)
    expect(parsed.spec.maxConcurrent).toBe(3)
  })

  it('rejects a spec without version 1 or units', () => {
    expect(parseAgentDagSpec({ version: 2, units: [] })).toMatchObject({
      ok: false,
      error: expect.stringContaining('version'),
    })
    expect(parseAgentDagSpec({ version: 1 })).toMatchObject({
      ok: false,
      error: expect.stringContaining('units'),
    })
  })

  it('only allows an empty unit list when the run integrates only', () => {
    expect(parseAgentDagSpec(spec([]))).toMatchObject({
      ok: false,
      error: expect.stringContaining('empty'),
    })
    const parsed = parseAgentDagSpec(spec([], { allowEmpty: true }))
    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect(parsed.spec.allowEmpty).toBe(true)
  })

  it('rejects graph links smuggled into the data', () => {
    const parsed = parseAgentDagSpec(spec([unit('a', { dependsOn: [['1', 0]] })]))
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) expect(parsed.error).toContain('[nodeId, slot]')
  })

  it('rejects duplicate ids, bad prompts, missing dependencies and cycles', () => {
    expect(parseAgentDagSpec(spec([unit('a'), unit('a')]))).toMatchObject({
      ok: false,
      error: expect.stringContaining('duplicate'),
    })
    expect(parseAgentDagSpec(spec([{ id: 'a', prompt: '   ' }]))).toMatchObject({
      ok: false,
      error: expect.stringContaining('prompt'),
    })
    expect(parseAgentDagSpec(spec([unit('a', { dependsOn: ['ghost'] })]))).toMatchObject({
      ok: false,
      error: expect.stringContaining('missing'),
    })
    expect(parseAgentDagSpec(spec([unit('a', { dependsOn: ['a'] })]))).toMatchObject({
      ok: false,
      error: expect.stringContaining('itself'),
    })
    expect(
      parseAgentDagSpec(spec([unit('a', { dependsOn: ['b'] }), unit('b', { dependsOn: ['a'] })])),
    ).toMatchObject({ ok: false, error: expect.stringContaining('cycle') })
  })

  it('caps the unit count', () => {
    const many = Array.from({ length: AGENT_DAG_MAX_UNITS + 1 }, (_, i) => unit(`u${i}`))
    expect(parseAgentDagSpec(spec(many))).toMatchObject({
      ok: false,
      error: expect.stringContaining(String(AGENT_DAG_MAX_UNITS)),
    })
  })
})

describe('normalizeAgentDagConcurrency', () => {
  it('clamps to 1..6 and defaults to 3', () => {
    expect(normalizeAgentDagConcurrency(undefined)).toBe(3)
    expect(normalizeAgentDagConcurrency(Number.NaN)).toBe(3)
    expect(normalizeAgentDagConcurrency(0)).toBe(1)
    expect(normalizeAgentDagConcurrency(4.7)).toBe(4)
    expect(normalizeAgentDagConcurrency(99)).toBe(6)
  })
})
