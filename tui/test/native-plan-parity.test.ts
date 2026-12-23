// Direct Rust contract tests for all 7 `cmd::plan::*` tools: executes directly
// against the `waw-tools` sidecar and verifies summaryForModel output,
// featureSteps injection, nested group promotion, done gate, disk mirrors
// (`.waw/plans/<session>.json` + `<planDir>/{meta,todos}.json`),
// `emitNativePlan` event/snapshot replay, cross-process locking with
// `PlanService`, and path-escape refusal.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { TemplateRow } from '@waw/plan-core'
import type { CallToolResult, ToolContext } from '../src/agent/types.js'
import type { DesktopToolPorts } from '../src/agent/desktop-ports/types.js'
import type { AgentEvent } from '../src/feed/events.js'
import { emitNativePlan } from '../src/agent/tools/desktop/register.js'
import { WawTools, resolveWawToolsBinary } from '../src/host/native-tools/waw-tools.js'
import { createPlanService } from '../src/plugins/plan/service.js'
import { createPlanSnapshotStore } from '../src/plugins/plan/snapshot.js'
import type { Plan } from '../src/plugins/plan/store.js'
import { summaryForModel } from '../src/plugins/plan/tools.js'

const binary = resolveWawToolsBinary()
const root = mkdtempSync(join(tmpdir(), 'waw-plan-'))
let client: WawTools | null = null

const CTX: ToolContext = {
  requestId: 'req-plan-contract',
  sessionId: 's1',
  signal: new AbortController().signal,
}

function parse(result: CallToolResult): unknown {
  const text = result.content.find((block) => block.type === 'text')?.text
  if (!text) return null
  return JSON.parse(text) as unknown
}

function textOf(result: CallToolResult): string {
  return result.content.find((block) => block.type === 'text')?.text ?? ''
}

function writePlanFile(plan: Plan | null): string {
  const dir = join(root, `case-${Math.random().toString(36).slice(2)}`)
  mkdirSync(join(dir, '.waw', 'plans'), { recursive: true })
  if (plan) {
    writeFileSync(join(dir, '.waw', 'plans', 's1.json'), JSON.stringify(plan), 'utf8')
  }
  return dir
}

function expectedGetFor(workspace: string): unknown {
  try {
    return summaryForModel(
      JSON.parse(readFileSync(join(workspace, '.waw', 'plans', 's1.json'), 'utf8')) as Plan,
    )
  } catch {
    return summaryForModel(null)
  }
}

async function rustCall(
  name: string,
  workspace: string,
  args: Record<string, unknown> = {},
): Promise<CallToolResult> {
  if (!client) throw new Error('waw-tools binary not built')
  return client.call(name, { ...args, __sessionId: 's1' }, { workspaceRoot: workspace })
}

function readDiskPlan(workspace: string): Plan {
  return JSON.parse(readFileSync(join(workspace, '.waw', 'plans', 's1.json'), 'utf8')) as Plan
}

beforeAll(() => {
  if (binary) client = new WawTools(binary)
})

afterAll(() => {
  client?.close()
  rmSync(root, { recursive: true, force: true })
})

describe.skipIf(!binary)('cmd::plan::* contract', () => {
  it('cmd::plan::get matches summaryForModel for an active nested plan', async () => {
    const plan: Plan = {
      id: 'p1',
      sessionId: 's1',
      kind: 'feature',
      weight: 'standard',
      title: 'Ship the reader',
      objective: 'Ship it',
      status: 'active',
      planDir: '.waw/plans/p1',
      createdAt: '2026-12-12T00:00:00.000Z',
      updatedAt: '2026-12-12T00:00:00.000Z',
      todos: [
        {
          id: 't1',
          order: 1,
          title: 'Locate',
          mustComplete: true,
          status: 'in_progress',
          scaffoldStep: 'write-plan',
          detailAnchor: '',
          stage: 'locate',
        },
        {
          id: 't2',
          order: 2,
          title: 'Group',
          mustComplete: true,
          status: 'pending',
          scaffoldStep: 'implement',
          detailAnchor: '',
          stage: 'implement',
        },
        {
          id: 't3',
          order: 3,
          parentId: 't2',
          title: 'Inner',
          mustComplete: true,
          status: 'completed',
          scaffoldStep: 'fix',
          detailAnchor: '',
          stage: 'implement',
        },
      ],
    }
    const workspace = writePlanFile(plan)
    const rust = await rustCall('cmd::plan::get', workspace)
    const expected = expectedGetFor(workspace)
    expect(parse(rust)).toEqual(expected)
    expect(textOf(rust)).toBe(JSON.stringify(expected, null, 2))
  })

  it('cmd::plan::get returns plan:null when absent or cleared', async () => {
    const emptyWs = writePlanFile(null)
    const emptyRust = await rustCall('cmd::plan::get', emptyWs)
    expect(parse(emptyRust)).toEqual({ plan: null })
    expect(textOf(emptyRust)).toBe(JSON.stringify({ plan: null }, null, 2))

    const clearedWs = writePlanFile({
      id: 'p1',
      sessionId: 's1',
      kind: 'project',
      title: 'Old',
      objective: 'Old',
      status: 'cleared',
      planDir: '.waw/plans/p1',
      createdAt: '2026-12-12T00:00:00.000Z',
      updatedAt: '2026-12-12T00:00:00.000Z',
      todos: [],
    })
    expect(parse(await rustCall('cmd::plan::get', clearedWs))).toEqual({ plan: null })
  })

  it('cmd::plan::create supports kinds, weights, featureSteps injection, disk mirrors and validation', async () => {
    const specSteps: TemplateRow[] = [
      { scaffoldStep: 'specify', title: '明确需求写 spec', stage: 'locate' },
      { scaffoldStep: 'spec-plan', title: '设计方案', stage: 'locate' },
      { scaffoldStep: 'spec-implement', title: '按任务实现', stage: 'implement' },
      { scaffoldStep: 'spec-verify', title: '验收核对', stage: 'verify' },
    ]

    const quickWs = writePlanFile(null)
    const quickRes = await rustCall('cmd::plan::create', quickWs, {
      objective: 'Fix crash on startup',
      weight: 'quick',
    })
    expect(quickRes.isError).not.toBe(true)
    const quickDisk = readDiskPlan(quickWs)
    expect(quickDisk.weight).toBe('quick')
    expect(quickDisk.todos).toHaveLength(3)
    expect(quickDisk.planDir).toMatch(/^\.waw\/plans\/[0-9a-f]{16}$/)
    expect(quickDisk.planDir).not.toContain('\\')
    expect(parse(quickRes)).toMatchObject({ ok: true, ...summaryForModel(quickDisk) })

    const projectWs = writePlanFile(null)
    const projectRes = await rustCall('cmd::plan::create', projectWs, {
      objective: '初始化项目脚手架',
      weight: 'standard',
    })
    expect(projectRes.isError).not.toBe(true)
    expect(readDiskPlan(projectWs).kind).toBe('project')

    const deepWs = writePlanFile(null)
    const deepRes = await rustCall('cmd::plan::create', deepWs, {
      objective: 'Add export pipeline',
      kind: 'feature',
      weight: 'deep',
    })
    expect(deepRes.isError).not.toBe(true)
    const deepDisk = readDiskPlan(deepWs)
    expect(deepDisk.kind).toBe('feature')
    expect(deepDisk.weight).toBe('deep')
    expect(deepDisk.todos.length).toBeGreaterThan(3)

    const customWs = writePlanFile(null)
    const customRes = await rustCall('cmd::plan::create', customWs, {
      objective: 'Add spec-driven widget',
      weight: 'deep',
      title: 'Widget',
      __featureSteps: specSteps,
    })
    expect(customRes.isError).not.toBe(true)
    const customDisk = readDiskPlan(customWs)
    expect(customDisk.title).toBe('Widget')
    expect(customDisk.todos.map((t) => t.scaffoldStep)).toEqual([
      'specify',
      'spec-plan',
      'blast-radius',
      'spec-implement',
      'observability',
      'rollback',
      'spec-verify',
    ])

    // Verify mirror files `<planDir>/{meta,todos}.json` match disk plan.
    for (const ws of [quickWs, projectWs, deepWs, customWs]) {
      const disk = readDiskPlan(ws)
      const meta = JSON.parse(readFileSync(join(ws, disk.planDir, 'meta.json'), 'utf8')) as Record<
        string,
        unknown
      >
      expect(meta).toMatchObject({
        id: disk.id,
        sessionId: disk.sessionId,
        kind: disk.kind,
        weight: disk.weight,
        title: disk.title,
        objective: disk.objective,
        status: disk.status,
      })
      const todos = JSON.parse(readFileSync(join(ws, disk.planDir, 'todos.json'), 'utf8'))
      expect(todos).toEqual(disk.todos)
    }

    const blankRes = await rustCall('cmd::plan::create', writePlanFile(null), {
      objective: '   ',
    })
    expect(blankRes.isError).toBe(true)

    const tooLongRes = await rustCall('cmd::plan::create', writePlanFile(null), {
      objective: 'a'.repeat(4001),
    })
    expect(tooLongRes.isError).toBe(true)
  })

  it('runs the full add_todo, update_todo, delete_todo, update and clear lifecycle', async () => {
    const ws = writePlanFile(null)

    // No active plan errors & no-op clear reports cleared: false
    expect((await rustCall('cmd::plan::add_todo', ws, { title: 'Orphan' })).isError).toBe(true)
    expect(
      (await rustCall('cmd::plan::update_todo', ws, { todoId: 't1', status: 'completed' })).isError,
    ).toBe(true)
    expect((await rustCall('cmd::plan::delete_todo', ws, { todoId: 't1' })).isError).toBe(true)
    expect((await rustCall('cmd::plan::update', ws, { status: 'done' })).isError).toBe(true)
    const noopClear = await rustCall('cmd::plan::clear', ws, {})
    expect(noopClear.isError).not.toBe(true)
    expect(parse(noopClear)).toEqual({ ok: true, plan: null, cleared: false })

    // Create quick plan (t1, t2, t3)
    const created = await rustCall('cmd::plan::create', ws, {
      objective: 'Migrate plan writers',
      weight: 'quick',
    })
    expect(created.isError).not.toBe(true)
    expect(readDiskPlan(ws).todos.map((t) => t.id)).toEqual(['t1', 't2', 't3'])

    // Add child under t1 (turns t1 into group and advances current to next open leaf)
    const addChild = await rustCall('cmd::plan::add_todo', ws, {
      title: 'Child A',
      parentId: 't1',
    })
    expect(addChild.isError).not.toBe(true)
    const childA = readDiskPlan(ws).todos.find((t) => t.title === 'Child A')!
    expect(childA.parentId).toBe('t1')
    expect((parse(addChild) as { plan: { currentTodo: { id: string } } }).plan.currentTodo.id).toBe(
      't2',
    )

    // Add grandchild (depth 2 — allowed), then great-grandchild (depth 3 — refused)
    const grandRes = await rustCall('cmd::plan::add_todo', ws, {
      title: 'Grandchild',
      parentId: childA.id,
    })
    expect(grandRes.isError).not.toBe(true)
    const grand = readDiskPlan(ws).todos.find((t) => t.title === 'Grandchild')!
    expect(grand.parentId).toBe(childA.id)

    const tooDeep = await rustCall('cmd::plan::add_todo', ws, {
      title: 'Too deep',
      parentId: grand.id,
    })
    expect(tooDeep.isError).toBe(true)

    // Group update refusals & invalid status enum checks
    for (const status of ['in_progress', 'completed', 'skipped']) {
      expect((await rustCall('cmd::plan::update_todo', ws, { todoId: 't1', status })).isError).toBe(
        true,
      )
    }
    expect(
      (await rustCall('cmd::plan::update_todo', ws, { todoId: 't2', status: 'bogus' })).isError,
    ).toBe(true)
    expect(
      (await rustCall('cmd::plan::update_todo', ws, { todoId: 't2', status: 123 })).isError,
    ).toBe(true)
    expect(
      (await rustCall('cmd::plan::update_todo', ws, { todoId: '   ', status: 'completed' }))
        .isError,
    ).toBe(true)
    expect((await rustCall('cmd::plan::update_todo', ws, { todoId: 't2' })).isError).toBe(true)
    expect(
      (await rustCall('cmd::plan::update_todo', ws, { todoId: 't2', title: '   ' })).isError,
    ).toBe(true)

    // Rename + stage change
    const renamed = await rustCall('cmd::plan::update_todo', ws, {
      todoId: 't2',
      title: 'Implement Rust handlers',
      stage: 'implement',
    })
    expect(renamed.isError).not.toBe(true)
    expect(readDiskPlan(ws).todos.find((t) => t.id === 't2')).toMatchObject({
      title: 'Implement Rust handlers',
      stage: 'implement',
    })

    // Cascade delete t1 (removes t1 + Child A + Grandchild = 3) and renumbers t2, t3
    const deleted = await rustCall('cmd::plan::delete_todo', ws, { todoId: 't1' })
    expect(deleted.isError).not.toBe(true)
    const afterDelete = readDiskPlan(ws).todos
    expect(afterDelete.map((t) => [t.id, t.order])).toEqual([
      ['t2', 1],
      ['t3', 2],
    ])

    // Closing blocked by open todos
    const blockedDone = await rustCall('cmd::plan::update', ws, { status: 'done' })
    expect(blockedDone.isError).toBe(true)
    const blockedPayload = parse(blockedDone) as { openTodos?: Array<{ id: string }> }
    expect(blockedPayload.openTodos?.map((t) => t.id)).toEqual(['t2', 't3'])

    const paused = await rustCall('cmd::plan::update', ws, { status: 'paused' })
    expect(paused.isError).toBe(true)
    expect(parse(paused)).toEqual({ error: 'status must be "done" or "active"' })
    expect(readDiskPlan(ws).status).toBe('active')

    // Complete remaining two todos (t2, t3), then close, reopen, close, add_todo to reopen
    expect(
      (await rustCall('cmd::plan::update_todo', ws, { todoId: 't2', status: 'completed' })).isError,
    ).not.toBe(true)
    expect(
      (await rustCall('cmd::plan::update_todo', ws, { todoId: 't3', status: 'skipped' })).isError,
    ).not.toBe(true)
    expect((await rustCall('cmd::plan::update', ws, { status: 'done' })).isError).not.toBe(true)
    expect(readDiskPlan(ws).status).toBe('done')

    expect((await rustCall('cmd::plan::update', ws, { status: 'active' })).isError).not.toBe(true)
    expect(readDiskPlan(ws).status).toBe('active')

    expect((await rustCall('cmd::plan::update', ws, { status: 'done' })).isError).not.toBe(true)
    const postCloseAdd = await rustCall('cmd::plan::add_todo', ws, {
      title: 'Post-close task',
      mustComplete: false,
    })
    expect(postCloseAdd.isError).not.toBe(true)
    expect(readDiskPlan(ws).status).toBe('active')
    expect(readDiskPlan(ws).todos.some((t) => t.title === 'Post-close task')).toBe(true)

    // Clear reports cleared:true once, cleared:false on repeat, and get returns null
    const firstClear = await rustCall('cmd::plan::clear', ws, {})
    expect(parse(firstClear)).toEqual({ ok: true, plan: null, cleared: true })
    const secondClear = await rustCall('cmd::plan::clear', ws, {})
    expect(parse(secondClear)).toEqual({ ok: true, plan: null, cleared: false })
    expect(parse(await rustCall('cmd::plan::get', ws, {}))).toEqual({ plan: null })
  })

  it('emitNativePlan broadcasts plan_updated and persists configDir snapshots', async () => {
    const ws = writePlanFile(null)
    const configDir = join(root, `cfg-${Math.random().toString(36).slice(2)}`)
    mkdirSync(configDir, { recursive: true })
    const events: AgentEvent[] = []
    const ports = {
      workspaceRoot: ws,
      configDir,
      emit: (event: AgentEvent) => events.push(event),
    } as unknown as DesktopToolPorts

    const created = await rustCall('cmd::plan::create', ws, {
      objective: 'Emit test',
      weight: 'quick',
    })
    emitNativePlan(ports, 'cmd::plan::create', CTX, created)
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(events).toHaveLength(1)
    expect(events[0]?.type).toBe('plan_updated')
    const emittedPlan = (events[0] as { type: 'plan_updated'; plan: Plan | null }).plan
    expect(emittedPlan?.objective).toBe('Emit test')
    expect(emittedPlan?.todos).toHaveLength(3)

    const snapStore = createPlanSnapshotStore(configDir)
    const saved = await snapStore.read('s1')
    expect(saved?.id).toBe(emittedPlan?.id)

    const cleared = await rustCall('cmd::plan::clear', ws, {})
    emitNativePlan(ports, 'cmd::plan::clear', CTX, cleared)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(events).toHaveLength(2)
    expect((events[1] as { type: 'plan_updated'; plan: Plan | null }).plan).toBeNull()
    expect(await snapStore.read('s1')).toBeNull()
  })

  it('serializes concurrent PlanService and multi-process Rust sidecar mutations without lost updates', async () => {
    const ws = writePlanFile(null)
    const service = createPlanService(ws)
    const created = await service.create({ objective: 'Concurrency test', weight: 'quick' }, 's1')
    expect(created.ok).toBe(true)
    if (!created.ok || !created.plan) throw new Error('failed to seed plan')
    const planDir = created.plan.planDir

    const expectedTitles: string[] = []
    const secondClient = new WawTools(binary!)
    try {
      const perWriter = 10
      const tasks: Array<Promise<void>> = []

      tasks.push(
        service.updateTodo({ todoId: 't1', status: 'completed' }, 's1').then((res) => {
          expect(res.ok, `TS updateTodo t1 failed: ${res.ok ? '' : res.error}`).toBe(true)
        }),
      )
      tasks.push(
        rustCall('cmd::plan::update_todo', ws, { todoId: 't2', status: 'in_progress' }).then(
          (res) => {
            expect(res.isError === true, `Rust update_todo t2 failed: ${textOf(res)}`).toBe(false)
          },
        ),
      )

      for (let i = 0; i < perWriter; i += 1) {
        const tsTitle = `TS-${i}`
        const rust1Title = `RUST1-${i}`
        const rust2Title = `RUST2-${i}`
        expectedTitles.push(tsTitle, rust1Title, rust2Title)

        tasks.push(
          service.addTodo({ title: tsTitle }, 's1').then((res) => {
            expect(res.ok, `TS addTodo ${tsTitle} failed: ${res.ok ? '' : res.error}`).toBe(true)
          }),
        )
        tasks.push(
          rustCall('cmd::plan::add_todo', ws, { title: rust1Title }).then((res) => {
            expect(res.isError === true, `Rust1 add_todo ${rust1Title}: ${textOf(res)}`).toBe(false)
          }),
        )
        tasks.push(
          secondClient
            .call(
              'cmd::plan::add_todo',
              { title: rust2Title, __sessionId: 's1' },
              { workspaceRoot: ws },
            )
            .then((res) => {
              expect(res.isError === true, `Rust2 add_todo ${rust2Title}: ${textOf(res)}`).toBe(
                false,
              )
            }),
        )
      }

      await Promise.all(tasks)
    } finally {
      secondClient.close()
    }

    const disk = readDiskPlan(ws)
    expect(disk.todos).toHaveLength(3 + expectedTitles.length)
    const titles = new Set(disk.todos.map((t) => t.title))
    for (const title of expectedTitles) {
      expect(titles.has(title), `missing todo ${title}`).toBe(true)
    }
    expect(disk.todos.find((t) => t.id === 't1')?.status).toBe('completed')
    expect(disk.todos.find((t) => t.id === 't2')?.status).toBe('in_progress')

    const mirrorTodos = JSON.parse(readFileSync(join(ws, planDir, 'todos.json'), 'utf8'))
    expect(mirrorTodos).toEqual(disk.todos)

    const leftoverPlanDir = readdirSync(join(ws, '.waw', 'plans')).filter(
      (name) => name.endsWith('.lock') || name.endsWith('.tmp'),
    )
    expect(leftoverPlanDir).toEqual([])
    const leftoverMirrorDir = readdirSync(join(ws, planDir)).filter(
      (name) => name.endsWith('.lock') || name.endsWith('.tmp'),
    )
    expect(leftoverMirrorDir).toEqual([])
  })

  it('refuses tampered planDir escaping the workspace on both Rust and PlanService', async () => {
    const pairRoot = join(root, `tamper-${Math.random().toString(36).slice(2)}`)
    const outsideDir = join(pairRoot, 'outside')
    mkdirSync(outsideDir, { recursive: true })

    for (const badPlanDir of ['../outside', outsideDir]) {
      const ws = join(pairRoot, `ws-${Math.random().toString(36).slice(2)}`)
      mkdirSync(join(ws, '.waw', 'plans'), { recursive: true })
      const tampered: Plan = {
        id: 'p1',
        sessionId: 's1',
        kind: 'feature',
        weight: 'quick',
        title: 'Tampered',
        objective: 'Tampered planDir',
        status: 'active',
        planDir: badPlanDir,
        createdAt: '2026-12-12T00:00:00.000Z',
        updatedAt: '2026-12-12T00:00:00.000Z',
        todos: [
          {
            id: 't1',
            order: 1,
            title: 'One',
            mustComplete: true,
            status: 'pending',
            scaffoldStep: 'implement',
            detailAnchor: '',
            stage: 'implement',
          },
        ],
      }
      writeFileSync(join(ws, '.waw', 'plans', 's1.json'), JSON.stringify(tampered), 'utf8')

      const rustRes = await rustCall('cmd::plan::add_todo', ws, { title: 'Rust escape' })
      expect(rustRes.isError, `Rust should reject planDir=${badPlanDir}`).toBe(true)
      expect(existsSync(join(outsideDir, 'meta.json'))).toBe(false)
      expect(existsSync(join(outsideDir, 'todos.json'))).toBe(false)

      const service = createPlanService(ws)
      await expect(service.addTodo({ title: 'TS escape' }, 's1')).rejects.toThrow()
      expect(existsSync(join(outsideDir, 'meta.json'))).toBe(false)
      expect(existsSync(join(outsideDir, 'todos.json'))).toBe(false)
    }
  })
})
