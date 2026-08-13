import { describe, expect, it } from 'vitest'
import type { WorkflowObjectInfo, WorkflowPrompt } from '@waw/shared-types'
import { parseObjectInfo } from '../src/components/workflows/canvas/object-info'
import {
  autoLayoutPrompt,
  modelToPrompt,
  promptToModel,
} from '../src/components/workflows/canvas/prompt-graph'

const SAMPLE_INFO = {
  InputText: {
    class_type: 'InputText',
    display_name: 'Input Text',
    category: 'input',
    description: '',
    input: { required: { text: ['STRING', { default: '' }] }, optional: {} },
    output: ['STRING'],
    output_name: ['text'],
  },
  Agent: {
    class_type: 'Agent',
    display_name: 'Agent',
    category: 'agent',
    description: '',
    input: { required: { prompt: ['STRING', {}] }, optional: {} },
    output: ['AGENT_REPLY'],
    output_name: ['reply'],
  },
  Output: {
    class_type: 'Output',
    display_name: 'Output',
    category: 'output',
    description: '',
    input: { required: { value: ['ANY', {}] }, optional: {} },
    output: [],
    output_name: [],
  },
} as unknown as WorkflowObjectInfo

const SAMPLE_PROMPT: WorkflowPrompt = {
  '1': { class_type: 'InputText', inputs: { text: '你好' } },
  '2': { class_type: 'Agent', inputs: { prompt: ['1', 0] } },
  '3': { class_type: 'Output', inputs: { value: ['2', 0] } },
}

describe('prompt-graph', () => {
  it('parseObjectInfo 抽出 inputs/outputs', () => {
    const defs = parseObjectInfo(SAMPLE_INFO)
    expect(defs.find((d) => d.classType === 'Agent')?.inputs[0]?.name).toBe('prompt')
    expect(defs.find((d) => d.classType === 'Agent')?.outputs[0]?.type).toBe('AGENT_REPLY')
  })

  it('prompt ↔ model round-trip 保留 link 与字面量', () => {
    const defs = parseObjectInfo(SAMPLE_INFO)
    const model = promptToModel(SAMPLE_PROMPT, defs)
    const back = modelToPrompt(model)
    expect(back['1']?.inputs.text).toBe('你好')
    expect(back['2']?.inputs.prompt).toEqual(['1', 0])
    expect(back['3']?.inputs.value).toEqual(['2', 0])
  })

  it('autoLayoutPrompt 为无 ui 节点写入坐标', () => {
    const laid = autoLayoutPrompt(SAMPLE_PROMPT)
    expect(typeof laid['1']?._meta?.ui?.x).toBe('number')
    expect(typeof laid['2']?._meta?.ui?.y).toBe('number')
  })
})
