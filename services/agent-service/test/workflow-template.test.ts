import { describe, expect, it } from 'vitest'
import { WorkflowTemplateService } from '../src/workflow/templates/workflow-template.service'
import type { WorkflowPrompt } from '@waw/shared-types'

const prompt: WorkflowPrompt = {
  '1': { class_type: 'InputText', inputs: { text: 'hi' } },
  '2': { class_type: 'Output', inputs: { value: ['1', 0] } },
}

describe('WorkflowTemplateService', () => {
  it('内存模式 CRUD', async () => {
    const svc = new WorkflowTemplateService()
    const created = await svc.create('u1', { name: 'demo', description: 'd', prompt })
    expect(created.name).toBe('demo')
    const list = await svc.list('u1')
    expect(list).toHaveLength(1)
    expect(await svc.get('u1', created.id)).toMatchObject({ name: 'demo' })
    expect(await svc.get('u2', created.id)).toBeNull()
    await svc.update('u1', created.id, { name: 'demo2' })
    expect((await svc.get('u1', created.id))?.name).toBe('demo2')
    expect(await svc.remove('u1', created.id)).toBe(true)
    expect(await svc.list('u1')).toHaveLength(0)
  })

  it('拒绝非法 prompt', async () => {
    const svc = new WorkflowTemplateService()
    await expect(
      svc.create('u1', {
        name: 'bad',
        prompt: { a: { class_type: 'Nope', inputs: {} } },
      }),
    ).rejects.toThrow(/unknown class_type/)
  })
})
