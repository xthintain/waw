import { describe, expect, it } from 'vitest'
import type { WorkflowPrompt } from '@waw/shared-types'
import { ToolRegistry } from '../src/business/tools/surface/tool-registry'
import { registerWorkflowTools } from '../src/business/tools/workflow/workflow.tools'
import { WorkflowTemplateService } from '../src/workflow/templates/workflow-template.service'
import type { SessionStore } from '../src/business/session-store'
import type { WorkflowRunnerService } from '../src/workflow/runner/workflow-runner.service'

const prompt: WorkflowPrompt = {
  '1': { class_type: 'InputText', inputs: { text: 'hi' } },
  '2': { class_type: 'Output', inputs: { value: ['1', 0] } },
}

describe('workflow template edit tools', () => {
  it('list / get / update template via builtin tools', async () => {
    const templates = new WorkflowTemplateService()
    const created = await templates.create('u1', { name: 'gold', description: 'v1', prompt })
    const registry = new ToolRegistry()
    registerWorkflowTools(registry, {
      templates,
      runner: {} as WorkflowRunnerService,
      sessions: {} as SessionStore,
    })

    const list = await registry.get('workflow::list_templates')!.handler({}, { userId: 'u1' })
    expect(list.isError).toBeFalsy()
    expect(list.content[0]?.text).toContain(created.id)

    const got = await registry
      .get('workflow::get_template')!
      .handler({ templateId: created.id }, { userId: 'u1' })
    expect(got.isError).toBeFalsy()
    expect(got.content[0]?.text).toContain('"name": "gold"')

    const nextPrompt: WorkflowPrompt = {
      '1': { class_type: 'InputText', inputs: { text: 'hello' } },
      '2': { class_type: 'Output', inputs: { value: ['1', 0] } },
    }
    const updated = await registry
      .get('workflow::update_template')!
      .handler({ templateId: created.id, name: 'gold-v2', prompt: nextPrompt }, { userId: 'u1' })
    expect(updated.isError).toBeFalsy()
    const row = await templates.get('u1', created.id)
    expect(row?.name).toBe('gold-v2')
    expect((row?.prompt['1']?.inputs as { text?: string })?.text).toBe('hello')
  })
})

describe('workflow validate/run via templateId (免回填整图)', () => {
  it('validate 传 templateId 自动读取模板图校验，无需回填整图', async () => {
    const templates = new WorkflowTemplateService()
    const created = await templates.create('u2', { name: 't1', description: '', prompt })
    const registry = new ToolRegistry()
    registerWorkflowTools(registry, {
      templates,
      runner: {} as WorkflowRunnerService,
      sessions: {} as SessionStore,
    })

    const res = await registry
      .get('workflow::validate')!
      .handler({ templateId: created.id }, { userId: 'u2' })
    expect(res.isError).toBeFalsy()
    const text = res.content[0]?.text ?? ''
    expect(text).toContain('"ok": true')
  })

  it('validate 无 templateId 也无 prompt 时返回指引而非占位', async () => {
    const templates = new WorkflowTemplateService()
    const registry = new ToolRegistry()
    registerWorkflowTools(registry, {
      templates,
      runner: {} as WorkflowRunnerService,
      sessions: {} as SessionStore,
    })
    const res = await registry.get('workflow::validate')!.handler({}, { userId: 'u2' })
    expect(res.isError).toBe(true)
    expect(res.content[0]?.text).toContain('templateId')
  })

  it('run 传 templateId 时用模板图运行，并透传资源', async () => {
    const templates = new WorkflowTemplateService()
    const created = await templates.create('u3', { name: 't2', description: '', prompt })
    const captured: Array<Record<string, unknown>> = []
    const runner = {
      createRun: async (_userId: string, body: Record<string, unknown>) => {
        captured.push(body)
        return { id: 'run-1', status: 'queued' }
      },
    } as unknown as WorkflowRunnerService
    const registry = new ToolRegistry()
    registerWorkflowTools(registry, { templates, runner, sessions: {} as SessionStore })

    const res = await registry
      .get('workflow::run')!
      .handler(
        { templateId: created.id, sessionId: 'sess-1', memoryMb: 128 },
        { userId: 'u3', sessionId: 'sess-1' },
      )
    expect(res.isError).toBeFalsy()
    expect(captured.length).toBe(1)
    expect(captured[0]).toMatchObject({ sessionId: 'sess-1', prompt })
  })

  it('run 无 templateId 也无 prompt 时返回指引', async () => {
    const templates = new WorkflowTemplateService()
    const registry = new ToolRegistry()
    registerWorkflowTools(registry, {
      templates,
      runner: {} as WorkflowRunnerService,
      sessions: {} as SessionStore,
    })
    const res = await registry
      .get('workflow::run')!
      .handler({ sessionId: 'sess-1' }, { userId: 'u3', sessionId: 'sess-1' })
    expect(res.isError).toBe(true)
    expect(res.content[0]?.text).toContain('templateId')
  })
})

describe('workflow::run 透传 maxConcurrent', () => {
  it('run 工具把 maxConcurrent 传给 runner（动态排队）', async () => {
    const templates = new WorkflowTemplateService()
    const created = await templates.create('u4', { name: 't3', description: '', prompt })
    const captured: Array<Record<string, unknown>> = []
    const runner = {
      createRun: async (_userId: string, body: Record<string, unknown>) => {
        captured.push(body)
        return { id: 'run-limit', status: 'queued' }
      },
    } as unknown as WorkflowRunnerService
    const registry = new ToolRegistry()
    registerWorkflowTools(registry, { templates, runner, sessions: {} as SessionStore })

    const res = await registry
      .get('workflow::run')!
      .handler(
        { templateId: created.id, sessionId: 'sess-1', maxConcurrent: 1 },
        { userId: 'u4', sessionId: 'sess-1' },
      )
    expect(res.isError).toBeFalsy()
    const resources = captured[0]?.resources as { maxConcurrent?: number }
    expect(resources?.maxConcurrent).toBe(1)
  })
})
