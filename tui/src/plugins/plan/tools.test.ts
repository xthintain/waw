import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { CallToolResult, ToolContext, ToolHandler } from '../../agent/types.js'
import { createPlanService, type PlanService } from './service.js'
import { planTools } from './tools.js'

const roots: string[] = []
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function setup(): { service: PlanService; call: ToolHandler; ctx: ToolContext } {
  const root = mkdtempSync(join(tmpdir(), 'waw-plan-tools-'))
  roots.push(root)
  const service = createPlanService(root)
  const entry = planTools(service).find(([def]) => def.name === 'cmd::plan::update')
  if (!entry) throw new Error('cmd::plan::update is not registered')
  return {
    service,
    call: entry[1],
    ctx: {
      requestId: 't',
      signal: new AbortController().signal,
      workspaceRoot: root,
      sessionId: 's1',
    },
  }
}

const text = (res: CallToolResult): string =>
  res.content.map((part) => (part.type === 'text' ? part.text : '')).join('')

describe('cmd::plan::update', () => {
  it('refuses to close a plan that still has open must todos', async () => {
    const { service, call, ctx } = setup()
    await service.create({ objective: '做一件事', kind: 'feature' }, 's1')

    const res = await call({ status: 'done' }, ctx)
    expect(res.isError).toBe(true)
    expect(text(res)).toContain('still open')
    expect((await service.read('s1'))?.status).toBe('active')
  })

  it('closes once every must todo is done, and can reopen', async () => {
    const { service, call, ctx } = setup()
    const created = await service.create({ objective: '做一件事', kind: 'feature' }, 's1')
    if (!created.ok || !created.plan) throw new Error('plan missing')
    const plan = created.plan
    for (const todo of plan.todos) {
      if (!todo.mustComplete) continue
      await service.updateTodo({ todoId: todo.id, status: 'completed' }, 's1')
    }

    const closed = await call({ status: 'done' }, ctx)
    expect(closed.isError).toBe(false)
    expect(text(closed)).toContain('"ended": true')
    expect((await service.read('s1'))?.status).toBe('done')

    const reopened = await call({ status: 'active' }, ctx)
    expect(reopened.isError).toBe(false)
    expect((await service.read('s1'))?.status).toBe('active')
  })

  it('rejects an unknown status and a session with no plan', async () => {
    const { call, ctx } = setup()
    expect((await call({ status: 'paused' }, ctx)).isError).toBe(true)
    const missing = await call({ status: 'done' }, ctx)
    expect(missing.isError).toBe(true)
    expect(text(missing)).toContain('no active plan')
  })
})
