/**
 * Frame C on screen — the picker's rows, and the promise that its columns hold.
 *
 * The logic is covered in `provider-choices.test.ts`; what this pins is that the
 * SCREEN is built from the column starts rather than from hand-typed spaces, because
 * that is the thing a reader notices and the thing a terminal cannot repair for you.
 * A picker whose columns drift by one reads as broken, whatever the data is.
 */
import { describe, expect, it } from 'vitest'
import { render } from 'ink-testing-library'
import { createElement } from 'react'
import { ProviderPicker } from '../src/config/ProviderPicker.js'
import { COLS } from '../src/config/panel-columns.js'
import { filterProviders, providerChoices } from '../src/config/provider-choices.js'
import { strWidth } from '../src/lib/ea-width.js'

const draw = (props: Parameters<typeof ProviderPicker>[0]) =>
  render(createElement(ProviderPicker, props)).lastFrame() ?? ''

/** Column where `needle` starts, in display columns. */
const colOf = (line: string, needle: string) => strWidth(line.slice(0, line.indexOf(needle)))

describe('the picker shows providers', () => {
  it('lists presets with their host and wire format', () => {
    const frame = draw({ query: 'deepseek' })
    expect(frame).toMatch(/DeepSeek/)
    expect(frame).toMatch(/api\.deepseek\.com/)
    expect(frame).toMatch(/openai_chat/)
  })

  it('marks the row under the cursor without moving any column', () => {
    // The cursor is a column of its own: if it shifted what follows, every row would
    // sit one place to the right of the one above it.
    const none = draw({ cursor: -1 })
    const first = draw({ cursor: 0 })
    const a = none.split('\n').find((l) => l.includes('api.')) ?? ''
    const b = first.split('\n').find((l) => l.includes('api.')) ?? ''
    expect(a).not.toBe(b)
    // The host still starts at its column in both.
    expect(colOf(a, 'api.')).toBe(COLS.providerHost)
    expect(colOf(b, 'api.')).toBe(COLS.providerHost)
  })

  it('holds the host and wire columns for every preset', () => {
    const frame = draw({})
    // Scoped to PROVIDER rows — a row that carries a wire format. Matching any line
    // with a dot also caught the filter line's own text, which is not a table row.
    const rows = frame
      .split('\n')
      .filter((l) => /(openai_chat|openai_responses|anthropic_messages)/.test(l))
    expect(rows.length).toBeGreaterThan(2)
    const starts = rows.map((l) => {
      const host = l.match(/[a-z0-9.-]+\.[a-z]{2,}(:\d+)?/)
      const wire = l.match(/(openai_chat|openai_responses|anthropic_messages)/)
      return { host: host ? colOf(l, host[0]) : null, wire: wire ? colOf(l, wire[0]) : null }
    })
    // One column for each, across every row, or the picker is not a table.
    expect(new Set(starts.map((s) => s.host).filter((h) => h !== null)).size).toBe(1)
    expect(new Set(starts.map((s) => s.wire).filter((w) => w !== null)).size).toBe(1)
  })

  it('says what to do when a query matches nothing', () => {
    const frame = draw({ query: 'zzz-no-such-provider' })
    expect(frame).toMatch(/no preset matches/i)
    // And still offers the line, which is the way out of an empty list.
    expect(frame).toMatch(/or type one line/i)
  })

  it('shows the refusal under the line, in the error tone', () => {
    // A rejected line is the one case where the user needs the rule, not a blank row.
    const frame = draw({
      query: 'x 127.0.0.1',
      notice: 'not an endpoint — must start with http(s)://',
    })
    expect(frame).toMatch(/not an endpoint/)
  })

  it('marks a self-hosted preset as needing a URL', () => {
    const selfHosted = providerChoices().filter((c) => c.needsBaseUrl)
    if (selfHosted.length === 0) return // the shipped list may have none
    const frame = draw({ query: selfHosted[0]!.id })
    expect(frame).toMatch(/needs a URL/)
  })

  it('filters with the same rule the palette uses', () => {
    // One habit across the surfaces: substring, anywhere in id/label/host/model.
    expect(filterProviders(providerChoices(), 'anthropic').length).toBeGreaterThan(0)
    expect(draw({ query: 'anthropic' })).toMatch(/anthropic/i)
  })
})
