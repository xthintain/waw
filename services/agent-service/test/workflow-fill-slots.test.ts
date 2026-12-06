import { describe, expect, it } from 'vitest'
import type { WorkflowPrompt } from '@waw/shared-types'
import { applyFillsReport, extractFillSlots } from '../src/workflow/graph/fill-slots'
import {
  buildSystemPromptForSession,
  filterToolsForSession,
  WORKFLOW_FILL_TOOL_NAME,
} from '../src/business/tools/workflow/workflow-session-tools'
import type { OpenAiTool } from '../src/business/tools/surface/tool-registry'

const sample: WorkflowPrompt = {
  '1': { class_type: 'InputText', inputs: { text: '默认标题' } },
  '2': { class_type: 'Agent', inputs: { prompt: ['1', 0] } },
  '3': { class_type: 'InputInt', inputs: { value: 3 } },
  '4': { class_type: 'Output', inputs: { value: ['2', 0] } },
}

describe('fill-slots', () => {
  it('抽取入口节点字面量，跳过连线', async () => {
    const slots = await extractFillSlots(sample)
    expect(slots.map((s) => s.key).sort()).toEqual(['1.text', '3.value'])
    expect(slots.find((s) => s.key === '1.text')?.current).toBe('默认标题')
  })

  it('applyFillsReport 写回字面量且保留边', async () => {
    const { prompt: next } = await applyFillsReport(sample, { '1.text': '黄金', '3.value': 7 })
    expect(next['1']?.inputs.text).toBe('黄金')
    expect(next['3']?.inputs.value).toBe(7)
    expect(next['2']?.inputs.prompt).toEqual(['1', 0])
  })
})

describe('workflow-session-tools', () => {
  const tools: OpenAiTool[] = [
    {
      type: 'function',
      function: { name: 'workflow::run', parameters: { type: 'object' } },
    },
    {
      type: 'function',
      function: {
        name: WORKFLOW_FILL_TOOL_NAME,
        parameters: { type: 'object', properties: { fills: { type: 'object' } } },
      },
    },
    {
      type: 'function',
      function: { name: 'shell::exec', parameters: { type: 'object' } },
    },
  ]

  it('未绑定：隐藏 fill_run，保留建图工具', () => {
    const out = filterToolsForSession(tools, { bound: false })
    expect(out.map((t) => t.function.name)).toEqual(['workflow::run', 'shell::exec'])
  })

  it('已绑定：隐藏建图工具，保留 fill_run + 其它', async () => {
    const slots = await extractFillSlots(sample)
    const out = filterToolsForSession(tools, {
      bound: true,
      fillSlots: slots,
      templateName: 'demo',
    })
    expect(out.map((t) => t.function.name)).toEqual([WORKFLOW_FILL_TOOL_NAME, 'shell::exec'])
    const fill = out.find((t) => t.function.name === WORKFLOW_FILL_TOOL_NAME)!
    expect(fill.function.description).toContain('demo')
  })

  it('绑定态 system prompt 含填参说明', async () => {
    const prompt = await buildSystemPromptForSession({
      boundTemplate: {
        id: 't1',
        name: '黄金',
        description: '',
        prompt: sample,
        createdAt: '',
        updatedAt: '',
      },
    })
    expect(prompt).toContain('workflow::fill_run')
    expect(prompt).toContain('黄金')
  })
})
