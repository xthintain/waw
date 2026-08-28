import { describe, expect, it } from 'vitest'
import { listNodeDefinitions } from '../src/workflow/nodes/catalog'
import { getNodeExecutor } from '../src/workflow/nodes/registry'
import { ALL_NODE_KINDS, fillableClassTypes, fillValueTypeFor } from '../src/workflow/nodes/kinds'
import { extractFillSlots } from '../src/workflow/graph/fill-slots'
import type { WorkflowPrompt } from '@waw/shared-types'

describe('NodeKind unify', () => {
  it('ALL_NODE_KINDS class_type 唯一且非空', () => {
    const types = ALL_NODE_KINDS.map((k) => k.def.class_type)
    expect(types.length).toBeGreaterThan(0)
    expect(new Set(types).size).toBe(types.length)
  })

  it('catalog keys === executor keys === ALL_NODE_KINDS', () => {
    const fromKinds = ALL_NODE_KINDS.map((k) => k.def.class_type).sort()
    const fromCatalog = listNodeDefinitions()
      .map((d) => d.class_type)
      .sort()
    expect(fromCatalog).toEqual(fromKinds)
    for (const t of fromKinds) {
      expect(getNodeExecutor(t), `missing executor: ${t}`).toBeTypeOf('function')
    }
  })

  it('fillable 节点都有 fillValueType；与 extractFillSlots 覆盖集一致', async () => {
    for (const k of ALL_NODE_KINDS.filter((x) => x.fillable)) {
      expect(k.fillValueType, k.def.class_type).toBeTruthy()
    }
    const fillable = [...(await fillableClassTypes())].sort()
    expect(fillable).toEqual(
      ['InputBoolean', 'InputFloat', 'InputInt', 'InputJson', 'InputText'].sort(),
    )
    const prompt: WorkflowPrompt = {
      '1': { class_type: 'InputText', inputs: { text: 'a' } },
      '2': { class_type: 'InputJson', inputs: { value: null } },
      '3': { class_type: 'InputInt', inputs: { value: 1 } },
      '4': { class_type: 'InputFloat', inputs: { value: 1.5 } },
      '5': { class_type: 'InputBoolean', inputs: { value: true } },
      '6': { class_type: 'Note', inputs: { value: 'x' } },
    }
    const slotTypes = [...new Set((await extractFillSlots(prompt)).map((s) => s.classType))].sort()
    expect(slotTypes).toEqual(fillable)
    expect(await fillValueTypeFor('InputText')).toBe('string')
    expect(await fillValueTypeFor('InputJson')).toBe('json')
    expect(await fillValueTypeFor('InputInt')).toBe('number')
    expect(await fillValueTypeFor('InputFloat')).toBe('number')
    expect(await fillValueTypeFor('InputBoolean')).toBe('boolean')
    expect(await fillValueTypeFor('Note')).toBeUndefined()
  })
})
