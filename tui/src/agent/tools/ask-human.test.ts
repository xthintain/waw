import { describe, expect, it } from 'vitest'
import {
  ASK_HUMAN_MAX_OPTIONS,
  askHumanDefinition,
  normalizeAskHumanOptions,
} from './ask-human.js'

describe('misc::ask_human options', () => {
  it('normalizes strings and label/value objects into one shape', () => {
    expect(
      normalizeAskHumanOptions([
        '重启后端',
        { label: '只重启沙盒', value: 'sandbox', description: '会打断当前任务' },
        { value: 'label-only' },
      ]),
    ).toEqual([
      { value: '重启后端', label: '重启后端' },
      { value: 'sandbox', label: '只重启沙盒', description: '会打断当前任务' },
      { value: 'label-only', label: 'label-only' },
    ])
  })

  it('drops blanks, duplicates and anything past the cap', () => {
    const raw = ['', '  ', 'same', 'same', ...Array.from({ length: 10 }, (_, i) => `o${i}`)]
    const out = normalizeAskHumanOptions(raw)
    expect(out).toHaveLength(ASK_HUMAN_MAX_OPTIONS)
    expect(out.filter((o) => o.value === 'same')).toHaveLength(1)
  })

  it('returns an empty list for a missing or malformed value', () => {
    expect(normalizeAskHumanOptions(undefined)).toEqual([])
    expect(normalizeAskHumanOptions('yes')).toEqual([])
    expect(normalizeAskHumanOptions([{ nope: 1 }, null])).toEqual([])
  })

  it('advertises options in the tool schema; the UI adds Other itself', () => {
    const schema = askHumanDefinition.inputSchema
    expect(schema.required).toEqual(['prompt'])
    expect(schema.properties).toMatchObject({
      options: { type: 'array', maxItems: ASK_HUMAN_MAX_OPTIONS },
    })
    expect(askHumanDefinition.usage).toContain('Other')
  })
})
