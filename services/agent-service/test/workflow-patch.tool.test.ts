import { describe, expect, it } from 'vitest'
import type { WorkflowPrompt } from '@waw/shared-types'
import { applyWorkflowPatch } from '../src/workflow/graph/patch'
import { ToolRegistry } from '../src/business/tools/surface/tool-registry'
import { registerWorkflowTools } from '../src/business/tools/workflow/workflow.tools'
import { WorkflowTemplateService } from '../src/workflow/templates/workflow-template.service'
import type { SessionStore } from '../src/business/session-store'
import type { WorkflowRunnerService } from '../src/workflow/runner/workflow-runner.service'

const base: WorkflowPrompt = {
  '1': { class_type: 'InputText', inputs: { text: 'hi' } },
  '2': { class_type: 'Output', inputs: { value: ['1', 0] } },
}

describe('applyWorkflowPatch', () => {
  it('setInput 逐点改字面量，保留其他节点与边', () => {
    const r = applyWorkflowPatch({
      prompt: base,
      ops: [{ op: 'setInput', nodeId: '1', field: 'text', value: '你好' }],
    })
    expect(r.ok).toBe(true)
    expect(r.applied).toBe(1)
    expect(r.prompt?.['1']?.inputs.text).toBe('你好')
    // 边保留
    expect(r.prompt?.['2']?.inputs.value).toEqual(['1', 0])
    expect(r.validation?.ok).toBe(true)
  })

  it('addNode + setLink 增量加一个中间节点', () => {
    const r = applyWorkflowPatch({
      prompt: { '1': { class_type: 'InputText', inputs: { text: 'x' } } },
      ops: [
        { op: 'addNode', nodeId: '3', class_type: 'Output', inputs: { value: ['1', 0] } },
        { op: 'addNode', nodeId: '4', class_type: 'TextCombine', inputs: {} },
      ],
    })
    expect(r.prompt?.['3']?.class_type).toBe('Output')
    expect(r.prompt?.['4']?.class_type).toBe('TextCombine')
  })

  it('removeNode 自动清除下游引用', () => {
    const r = applyWorkflowPatch({ prompt: base, ops: [{ op: 'removeNode', nodeId: '1' }] })
    expect(r.prompt?.['1']).toBeUndefined()
    // 下游 '2' 的 value 引用被清除
    expect(r.prompt?.['2']?.inputs.value).toBeUndefined()
  })

  it('removeNode strict 模式遇下游引用报错', () => {
    const r = applyWorkflowPatch({
      prompt: base,
      ops: [{ op: 'removeNode', nodeId: '1', strict: true }],
    })
    expect(r.errors?.[0]).toContain('仍被下游引用')
  })

  it('renameNode 同步更新边引用', () => {
    const r = applyWorkflowPatch({
      prompt: base,
      ops: [{ op: 'renameNode', nodeId: '1', newId: '10' }],
    })
    expect(r.prompt?.['10']?.inputs.text).toBe('hi')
    expect(r.prompt?.['1']).toBeUndefined()
    expect(r.prompt?.['2']?.inputs.value).toEqual(['10', 0])
  })

  it('addNode 已存在默认跳过，onExists=overwrite 可覆盖', () => {
    const r1 = applyWorkflowPatch({
      prompt: base,
      ops: [{ op: 'addNode', nodeId: '1', class_type: 'Output' }],
    })
    expect(r1.skipped?.[0]).toContain('已存在')

    const r2 = applyWorkflowPatch({
      prompt: base,
      ops: [{ op: 'addNode', nodeId: '1', class_type: 'Output', onExists: 'overwrite' }],
    })
    expect(r2.prompt?.['1']?.class_type).toBe('Output')
  })

  it('updateNode 批量合并 inputs', () => {
    const r = applyWorkflowPatch({
      prompt: { '9': { class_type: 'InputText', inputs: { text: 'a' } } },
      ops: [{ op: 'updateNode', nodeId: '9', inputs: { text: 'b' } }],
    })
    expect(r.prompt?.['9']?.inputs.text).toBe('b')
  })
})

describe('workflow::patch_template tool', () => {
  it('通过内置工具对模板逐点打补丁并持久化', async () => {
    const templates = new WorkflowTemplateService()
    const created = await templates.create('u1', { name: 'gold', prompt: base })
    const registry = new ToolRegistry()
    registerWorkflowTools(registry, {
      templates,
      runner: {} as WorkflowRunnerService,
      sessions: {} as SessionStore,
    })

    const res = await registry.get('workflow::patch_template')!.handler(
      {
        templateId: created.id,
        ops: [{ op: 'setInput', nodeId: '1', field: 'text', value: '批量修改' }],
      },
      { userId: 'u1' },
    )
    expect(res.isError).toBeFalsy()
    const row = await templates.get('u1', created.id)
    expect((row?.prompt['1']?.inputs as { text?: string })?.text).toBe('批量修改')
  })
})

describe('workflow::validate 空输入防护', () => {
  const registry = new ToolRegistry()
  registerWorkflowTools(registry, {
    templates: new WorkflowTemplateService(),
    runner: {} as WorkflowRunnerService,
    sessions: {} as SessionStore,
  })

  it('空串 prompt 返回带指引的错误而非空结果', async () => {
    const res = await registry
      .get('workflow::validate')!
      .handler({ prompt: '  ' }, { userId: 'u1' })
    expect(res.isError).toBe(true)
    const text = res.content[0]?.text ?? ''
    expect(text).toContain('workflow::validate 需要传入要校验的整张 prompt 图')
    expect(text).toContain('workflow::get_template')
  })

  it('合法对象图返回 ok', async () => {
    const res = await registry
      .get('workflow::validate')!
      .handler({ prompt: base }, { userId: 'u1' })
    expect(res.isError).toBeFalsy()
    const parsed = JSON.parse(res.content[0]?.text ?? '{}') as { ok?: boolean }
    expect(parsed.ok).toBe(true)
  })
})
