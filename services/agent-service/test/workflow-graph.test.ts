import { describe, expect, it } from 'vitest'
import { validateWorkflowPrompt, topoSort } from '../src/workflow/graph/validate'
import { resolveNodeInputs, isWorkflowLink } from '../src/workflow/graph/types'
import type { WorkflowPrompt } from '@waw/shared-types'

describe('workflow graph', () => {
  it('校验合法 InputText→Output 图', () => {
    const prompt: WorkflowPrompt = {
      '1': { class_type: 'InputText', inputs: { text: 'hello' } },
      '2': { class_type: 'Output', inputs: { value: ['1', 0] } },
    }
    const r = validateWorkflowPrompt(prompt)
    expect(r.ok).toBe(true)
    expect(r.order).toEqual(['1', '2'])
  })

  it('拒绝未知节点与环', () => {
    expect(validateWorkflowPrompt({ a: { class_type: 'NoSuch', inputs: {} } }).ok).toBe(false)
    const cyclic: WorkflowPrompt = {
      a: { class_type: 'Output', inputs: { value: ['b', 0] } },
      b: { class_type: 'Output', inputs: { value: ['a', 0] } },
    }
    expect(validateWorkflowPrompt(cyclic).ok).toBe(false)
    expect(topoSort(cyclic)).toBeNull()
  })

  it('解析边引用', () => {
    expect(isWorkflowLink(['1', 0])).toBe(true)
    const outs = new Map<string, unknown[]>([['1', ['hi']]])
    expect(resolveNodeInputs({ value: ['1', 0] }, outs)).toEqual({ value: 'hi' })
  })
})
