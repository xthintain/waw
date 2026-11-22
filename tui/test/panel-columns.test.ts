import { describe, expect, it } from 'vitest'
import { COLS, at, modelRow, providerRow, row, rowWithRight } from '../src/config/panel-columns.js'
import { strWidth } from '../src/lib/ea-width.js'

/** Where does the cell that starts with `needle` begin? */
const colOf = (line: string, needle: string) => strWidth(line.slice(0, line.indexOf(needle)))

describe('the panel’s columns line up by construction', () => {
  it('starts every value at the same column, whatever the label', () => {
    const lines = [
      row('shell', '‹ pwsh ›'),
      row('body leading', '‹ 1.5 ›'),
      row('auto compact', '‹ on ›'),
      row('threshold', '‹ 85% ›'),
    ]
    for (const l of lines) expect(colOf(l, '‹')).toBe(COLS.value)
  })

  it('starts every label at the same column', () => {
    for (const l of [row('shell', 'x'), row('threshold', 'x')])
      expect(strWidth(l.slice(0, l.indexOf(l.trim())))).toBe(COLS.label)
  })

  it('counts CJK labels in columns, not code units', () => {
    // A two-column glyph is what breaks hand-aligned tables; the padding has to
    // measure the way the terminal draws.
    const l = row('正文行距', '‹ 1.5 ›')
    expect(colOf(l, '‹')).toBe(COLS.value)
  })

  it('puts the right column at one start for every row that has one', () => {
    const a = rowWithRight('shell', '‹ pwsh ›', 'env')
    const b = rowWithRight('api key', '•••••• set', 'env')
    expect(colOf(a, 'env')).toBe(COLS.right)
    expect(colOf(b, 'env')).toBe(COLS.right)
  })

  it('lets a value that overruns push the right column, never overlap it', () => {
    // Overrun is allowed (the value is the truth); colliding with it is not.
    const long = rowWithRight('provider', '‹ vLLM (local, via gateway) ›', '· was')
    expect(colOf(long, '· was')).toBeGreaterThanOrEqual(COLS.right)
    expect(long.indexOf('· was')).toBeGreaterThan(long.indexOf('›'))
  })

  it('leaves the right column off a row that has nothing to say there', () => {
    // Blank right columns are how the eye finds the rows that DO — padding every row
    // out to it would erase that.
    expect(row('threshold', '‹ 85% ›').endsWith(' ')).toBe(false)
  })

  it('holds the provider columns when one cell is longer than its slot', () => {
    // The regression this exists for: an endpoint longer than the column must push
    // the NEXT column, never the row's own start.
    const short = providerRow({
      marker: '●',
      id: 'a',
      host: 'h/v1',
      wire: 'openai_chat',
      model: 'm',
    })
    const long = providerRow({
      marker: '○',
      id: 'vllm-local',
      host: '192.168.90.62:8000',
      wire: 'openai_responses',
      model: 'DeepSeek-V4.1-Flash',
    })
    for (const line of [short, long]) {
      const marker = line.includes('●') ? line.indexOf('●') : line.indexOf('○')
      expect(marker).toBe(COLS.marker)
    }
    // The id / host / wire starts are identical across the two rows.
    const startOf = (line: string, cell: string) => line.indexOf(cell)
    expect(startOf(short, 'a')).toBe(COLS.providerId)
    expect(startOf(long, 'vllm-local')).toBe(COLS.providerId)
    expect(startOf(short, 'h/v1')).toBe(COLS.providerHost)
    expect(startOf(long, '192.168.90.62:8000')).toBe(COLS.providerHost)
    expect(startOf(short, 'openai_chat')).toBe(COLS.providerWire)
    expect(startOf(long, 'openai_responses')).toBe(COLS.providerWire)
    expect(startOf(short, 'm')).toBe(COLS.providerModel)
    expect(startOf(long, 'DeepSeek-V4.1-Flash')).toBe(COLS.providerModel)
  })

  it('holds the wire column when the model cell is empty', () => {
    // The picker leaves the model empty and rides 'needs a URL' after the row, so an
    // empty cell must not move the columns before it.
    const line = providerRow({ marker: ' ', id: 'a', host: 'h/v1', wire: 'openai_chat', model: '' })
    expect(line.indexOf('openai_chat')).toBe(COLS.providerWire)
    // …and the empty tail is not padded out: a row that ends in spaces truncates
    // into a naked `…` at the terminal edge (`● default      …`).
    expect(line.endsWith(' ')).toBe(false)
  })

  it('puts the pending note after the model column, not over it', () => {
    const withNote = providerRow(
      { marker: '○', id: 'a', host: 'h', wire: 'openai_chat', model: 'm' },
      '· was',
    )
    expect(withNote.indexOf('· was')).toBeGreaterThan(withNote.indexOf('m'))
  })

  it('at() never returns a column past its target when the text already overruns', () => {
    // Overrun is allowed (the next column moves); a negative pad is not.
    expect(at(4, 'a-very-long-label', 0)).toBe('a-very-long-label')
  })
})

describe('the /model rows keep the source label off the model id', () => {
  it('separates the id from its source when the id is longer than the column', () => {
    // The regression this exists for, seen in a real terminal: the id overran its slot,
    // the pad clamped to zero, and the row read `deepseek-ai/DeepSeek-V4.1-Flashendpoint`
    // — two cells fused into one word. The same fault `providerRow` was written to stop.
    const line = modelRow({ mark: '○', id: 'deepseek-ai/DeepSeek-V4.1-Flash', source: 'endpoint' })
    expect(line).toContain('deepseek-ai/DeepSeek-V4.1-Flash endpoint')
    expect(line).not.toContain('Flashendpoint')
  })

  it('separates them for every shipped model name', () => {
    // Every one of these is a real row from the endpoint, and every one overruns the
    // default slot — so the guard has to hold for all of them, not just the longest.
    const ids = [
      'deepseek-ai/DeepSeek-V4-Flash-0731',
      'deepseek-ai/DeepSeek-V4.1-Flash',
      'DeepSeek-V4.1-Flash',
      'deepseek-ai/DeepSeek-V4-Flash-Vision-Exp',
    ]
    for (const id of ids) {
      const line = modelRow({ mark: '○', id, source: 'endpoint' })
      expect(line).toContain(`${id} endpoint`)
      expect(line).not.toContain('endpoint '.repeat(1) + 'endpoint')
      expect(line.endsWith('endpoint')).toBe(true)
    }
  })

  it('leaves no trailing gap on the row that is in force', () => {
    // 'in force' carries no label, so nothing may be padded after the id.
    const line = modelRow({ mark: '●', id: 'deepseek-chat', source: 'in force' })
    expect(line.endsWith(' ')).toBe(false)
    expect(line).toContain('deepseek-chat')
  })

  it('starts every row at the marker column', () => {
    for (const line of [
      modelRow({ mark: '›', id: 'a', source: 'preset' }),
      modelRow({ mark: '○', id: 'deepseek-ai/DeepSeek-V4.1-Flash', source: 'endpoint' }),
    ]) {
      expect(strWidth(line.slice(0, line.search(/[›●○]/)))).toBe(COLS.marker)
    }
  })

  it('puts the source label ON the value column when the id fits', () => {
    // The aligned case, and the one a pad computed from the wrong origin silently
    // drifts by one: the label lines up with the filter line's value, not near it.
    const line = modelRow({ mark: '○', id: 'short', source: 'preset' })
    expect(line.indexOf('preset')).toBe(COLS.value)
  })

  it('pushes the label one space past an id that overran, keeping them apart', () => {
    // Overrun is allowed; a collision is not. The id ends where it ends and the label
    // follows one space later — never fused, and never a negative pad.
    const id = 'deepseek-ai/DeepSeek-V4.1-Flash'
    const line = modelRow({ mark: '○', id, source: 'endpoint' })
    const end = COLS.marker + strWidth('○') + strWidth(id)
    expect(line.indexOf('endpoint')).toBe(end + 1)
  })
})
