import { describe, expect, it } from 'vitest'
import type { WorkflowPrompt } from '@waw/shared-types'
import { ToolRegistry } from '../src/business/tools/tool-registry'
import { registerWorkflowTools } from '../src/business/tools/workflow.tools'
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
