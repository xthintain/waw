import { describe, expect, it } from 'vitest'
import { validateWorkflowPrompt } from '../src/workflow/graph/validate'
import { listNodeDefinitions, getNodeDefinition } from '../src/workflow/nodes/catalog'
import { typesCompatible, toObjectInfoEntry } from '../src/workflow/nodes/comfy-schema'
import type { WorkflowPrompt } from '@waw/shared-types'

describe('comfy-aligned node catalog', () => {
  it('目录含 Agent / TextCombine 等且可转 object_info', () => {
    const types = listNodeDefinitions().map((d) => d.class_type)
    expect(types).toContain('Agent')
    expect(types).toContain('TextCombine')
    expect(types).toContain('JsonGet')
    const agent = getNodeDefinition('Agent')!
    const info = toObjectInfoEntry(agent)
    expect(info.output).toEqual(['AGENT_REPLY', 'STRING'])
    expect((info.input as { required: Record<string, unknown> }).required.prompt).toBeTruthy()
  })

  it('类型兼容规则', () => {
    expect(typesCompatible('STRING', 'STRING')).toBe(true)
    expect(typesCompatible('AGENT_REPLY', 'STRING')).toBe(true)
    expect(typesCompatible('INT', 'STRING')).toBe(false)
    expect(typesCompatible('STRING', 'ANY')).toBe(true)
  })

  it('校验槽位类型不匹配', () => {
    const prompt: WorkflowPrompt = {
      '1': { class_type: 'InputInt', inputs: { value: 1 } },
      '2': { class_type: 'Agent', inputs: { prompt: ['1', 0] } },
    }
    const r = validateWorkflowPrompt(prompt)
    expect(r.ok).toBe(false)
    expect(r.errors?.some((e) => e.includes('type mismatch'))).toBe(true)
  })

  it('合法 TextCombine→Agent 图通过', () => {
    const prompt: WorkflowPrompt = {
      '1': { class_type: 'InputText', inputs: { text: 'a' } },
      '2': { class_type: 'InputText', inputs: { text: 'b' } },
      '3': {
        class_type: 'TextCombine',
        inputs: { text_a: ['1', 0], text_b: ['2', 0], separator: ' ' },
      },
      '4': { class_type: 'Agent', inputs: { prompt: ['3', 0] } },
      '5': { class_type: 'Output', inputs: { value: ['4', 0] } },
    }
    const r = validateWorkflowPrompt(prompt)
    expect(r.ok).toBe(true)
    expect(r.order?.[0]).toBe('1')
  })
})
