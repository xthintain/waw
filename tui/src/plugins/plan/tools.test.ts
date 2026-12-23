import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { ToolRegistry } from '../../agent/tool-registry.js'
import { applyNativeToolRuntime } from '../../agent/tools/desktop/native-runtime.js'
import type { CallToolResult, ToolContext, ToolHandler } from '../../agent/types.js'
import { WawTools, resolveWawToolsBinary } from '../../host/native-tools/waw-tools.js'
import { createPlanService, type PlanService } from './service.js'
import { planTools } from './tools.js'

const binary = resolveWawToolsBinary()
let nativeTools: WawTools | undefined
const roots: string[] = []

beforeAll(() => {
  if (binary) nativeTools = new WawTools(binary)
})

afterAll(async () => {
  await nativeTools?.close()
})

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function setup(opts: { native?: boolean } = {}): {
  service: PlanService
  call: ToolHandler
  ctx: ToolContext
} {
  const root = mkdtempSync(join(tmpdir(), 'waw-plan-tools-'))
  roots.push(root)
  const service = createPlanService(root)
  const registry = new ToolRegistry()
  for (const [def, handler] of planTools(service)) registry.register(def, handler)
  if (opts.native && nativeTools) {
    applyNativeToolRuntime(
      registry,
      nativeTools,
      () => root,
      (name, _args, ctx) =>
        name.startsWith('cmd::plan::')
          ? { sessionId: ctx.sessionId, workspaceRoot: root }
          : undefined,
    )
  }
  const entry = registry.get('cmd::plan::update')
  if (!entry) throw new Error('cmd::plan::update is not registered')
  return {
    service,
    call: entry.handler,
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
  it.skipIf(!binary)('refuses to close a plan that still has open must todos', async () => {
    const { service, call, ctx } = setup({ native: true })
    await service.create({ objective: '做一件事', kind: 'feature' }, 's1')

    const res = await call({ status: 'done' }, ctx)
    expect(res.isError).toBe(true)
    expect(text(res)).toContain('still open')
    expect((await service.read('s1'))?.status).toBe('active')
  })

  it.skipIf(!binary)('closes once every must todo is done, and can reopen', async () => {
    const { service, call, ctx } = setup({ native: true })
    const created = await service.create({ objective: '做一件事', kind: 'feature' }, 's1')
    if (!created.ok || !created.plan) throw new Error('plan missing')
    const plan = created.plan
    for (const todo of plan.todos) {
      if (!todo.mustComplete) continue
      await service.updateTodo({ todoId: todo.id, status: 'completed' }, 's1')
    }

    const closed = await call({ status: 'done' }, ctx)
    expect(closed.isError).toBeFalsy()
    expect(text(closed)).toContain('"ended": true')
    expect((await service.read('s1'))?.status).toBe('done')

    const reopened = await call({ status: 'active' }, ctx)
    expect(reopened.isError).toBeFalsy()
    expect((await service.read('s1'))?.status).toBe('active')
  })

  it.skipIf(!binary)('rejects an unknown status and a session with no plan', async () => {
    const { call, ctx } = setup({ native: true })
    expect((await call({ status: 'paused' }, ctx)).isError).toBe(true)
    const missing = await call({ status: 'done' }, ctx)
    expect(missing.isError).toBe(true)
    expect(text(missing)).toContain('no active plan')
  })

  it('returns a Rust-only error when the TS handler is invoked directly', async () => {
    const { call, ctx } = setup()
    const res = await call({ status: 'done' }, ctx)
    expect(res.isError).toBe(true)
    expect(text(res)).toContain('waw-tools')
  })
})
