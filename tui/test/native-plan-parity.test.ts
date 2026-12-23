// Cross-language parity for all 7 `cmd::plan::*` tools: the TS `planTools`
// + `createPlanService` is the reference, the sidecar executes against the
// same `.waw/plans/<session>.json` + `<planDir>/{meta,todos}.json` layout.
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
import type { CallToolResult, ToolContext, ToolHandler } from '../src/agent/types.js'
import type { DesktopToolPorts } from '../src/agent/desktop-ports/types.js'
import type { AgentEvent } from '../src/feed/events.js'
import { emitNativePlan } from '../src/agent/tools/desktop/register.js'
import { WawTools, resolveWawToolsBinary } from '../src/host/native-tools/waw-tools.js'
import { createPlanService } from '../src/plugins/plan/service.js'
import { createPlanSnapshotStore } from '../src/plugins/plan/snapshot.js'
import type { Plan } from '../src/plugins/plan/store.js'
import { planTools, summaryForModel } from '../src/plugins/plan/tools.js'

const binary = resolveWawToolsBinary()
const root = mkdtempSync(join(tmpdir(), 'waw-plan-'))
let client: WawTools | null = null

const CTX: ToolContext = {
  requestId: 'req-plan-parity',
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

function makeTsHandlers(
  workspace: string,
  featureSteps?: readonly TemplateRow[],
): Map<string, ToolHandler> {
  const service = createPlanService(
    workspace,
    undefined,
    featureSteps ? { featureSteps: () => featureSteps } : {},
  )
  return new Map(planTools(service).map(([def, handler]) => [def.name, handler]))
}

/** Normalize random plan/todo IDs, planDir and timestamps for structural comparison. */
function normalizePayload(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(normalizePayload)
  const out: Record<string, unknown> = {}
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (key === 'id' && typeof val === 'string' && /^[0-9a-f]{16}$/.test(val)) {
      out[key] = '<PLAN_ID>'
    } else if (key === 'id' && typeof val === 'string' && /^t[0-9a-f]{8}$/.test(val)) {
      out[key] = '<TODO_ID>'
    } else if (key === 'parentId' && typeof val === 'string' && /^t[0-9a-f]{8}$/.test(val)) {
      out[key] = '<TODO_ID>'
    } else if (key === 'planDir' && typeof val === 'string') {
      out[key] = val.replace(/[0-9a-f]{16}$/, '<PLAN_ID>')
    } else if ((key === 'createdAt' || key === 'updatedAt') && typeof val === 'string') {
      out[key] = '<ISO>'
    } else {
      out[key] = normalizePayload(val)
    }
  }
  return out
}

function readDiskPlan(workspace: string): Plan {
  return JSON.parse(readFileSync(join(workspace, '.waw', 'plans', 's1.json'), 'utf8')) as Plan
}

function assertPairParity(tsRes: CallToolResult, rustRes: CallToolResult): void {
  expect(rustRes.isError === true).toBe(tsRes.isError === true)
  expect(normalizePayload(parse(rustRes))).toEqual(normalizePayload(parse(tsRes)))
}

beforeAll(() => {
  if (binary) client = new WawTools(binary)
})

afterAll(() => {
  client?.close()
  rmSync(root, { recursive: true, force: true })
})

describe.skipIf(!binary)('cmd::plan::* parity', () => {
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

  it('cmd::plan::create matches TS across kinds, weights, featureSteps, disk mirrors and validation', async () => {
    const specSteps: TemplateRow[] = [
      { scaffoldStep: 'specify', title: '明确需求写 spec', stage: 'locate' },
      { scaffoldStep: 'spec-plan', title: '设计方案', stage: 'locate' },
      { scaffoldStep: 'spec-implement', title: '按任务实现', stage: 'implement' },
      { scaffoldStep: 'spec-verify', title: '验收核对', stage: 'verify' },
    ]
    const cases: Array<{
      args: Record<string, unknown>
      featureSteps?: readonly TemplateRow[]
    }> = [
      { args: { objective: 'Fix crash on startup', weight: 'quick' } },
      { args: { objective: '初始化项目脚手架', weight: 'standard' } },
      { args: { objective: 'Add export pipeline', kind: 'feature', weight: 'deep' } },
      {
        args: { objective: 'Add spec-driven widget', weight: 'deep', title: 'Widget' },
        featureSteps: specSteps,
      },
      { args: { objective: '   ' } },
      { args: { objective: 'a'.repeat(4001) } },
    ]

    for (const c of cases) {
      const tsWs = writePlanFile(null)
      const rustWs = writePlanFile(null)
      const ts = makeTsHandlers(tsWs, c.featureSteps)
      const tsRes = await ts.get('cmd::plan::create')!(c.args, CTX)
      const rustRes = await rustCall('cmd::plan::create', rustWs, {
        ...c.args,
        ...(c.featureSteps ? { __featureSteps: c.featureSteps } : {}),
      })
      assertPairParity(tsRes, rustRes)

      if (!tsRes.isError) {
        const tsDisk = readDiskPlan(tsWs)
        const rustDisk = readDiskPlan(rustWs)
        expect(tsDisk.planDir).toMatch(/^\.waw\/plans\/[0-9a-f]{16}$/)
        expect(rustDisk.planDir).toMatch(/^\.waw\/plans\/[0-9a-f]{16}$/)
        expect(tsDisk.planDir).not.toContain('\\')
        expect(rustDisk.planDir).not.toContain('\\')
        expect(normalizePayload(rustDisk)).toEqual(normalizePayload(tsDisk))
        const tsMeta = JSON.parse(readFileSync(join(tsWs, tsDisk.planDir, 'meta.json'), 'utf8'))
        const rustMeta = JSON.parse(
          readFileSync(join(rustWs, rustDisk.planDir, 'meta.json'), 'utf8'),
        )
        expect(normalizePayload(rustMeta)).toEqual(normalizePayload(tsMeta))
        const tsTodos = JSON.parse(readFileSync(join(tsWs, tsDisk.planDir, 'todos.json'), 'utf8'))
        const rustTodos = JSON.parse(
          readFileSync(join(rustWs, rustDisk.planDir, 'todos.json'), 'utf8'),
        )
        expect(normalizePayload(rustTodos)).toEqual(normalizePayload(tsTodos))
      }
    }
  })

  it('matches TS through full add_todo, update_todo, delete_todo, update and clear lifecycle', async () => {
    const tsWs = writePlanFile(null)
    const rustWs = writePlanFile(null)
    const ts = makeTsHandlers(tsWs)

    const runBoth = async (name: string, args: Record<string, unknown> = {}) => {
      const tsRes = await ts.get(name)!(args, CTX)
      const rustRes = await rustCall(name, rustWs, args)
      assertPairParity(tsRes, rustRes)
      return { tsRes, rustRes }
    }

    // No active plan errors & no-op clear reports cleared: false
    await runBoth('cmd::plan::add_todo', { title: 'Orphan' })
    await runBoth('cmd::plan::update_todo', { todoId: 't1', status: 'completed' })
    await runBoth('cmd::plan::delete_todo', { todoId: 't1' })
    await runBoth('cmd::plan::update', { status: 'done' })
    const noopClear = await runBoth('cmd::plan::clear', {})
    expect(parse(noopClear.tsRes)).toEqual({ ok: true, plan: null, cleared: false })
    expect(parse(noopClear.rustRes)).toEqual({ ok: true, plan: null, cleared: false })

    // Create quick plan (t1, t2, t3)
    await runBoth('cmd::plan::create', { objective: 'Migrate plan writers', weight: 'quick' })

    // Add child under t1 (turns t1 into group and advances current to child)
    await runBoth('cmd::plan::add_todo', { title: 'Child A', parentId: 't1' })
    const tsChildA = readDiskPlan(tsWs).todos.find((t) => t.title === 'Child A')!
    const rustChildA = readDiskPlan(rustWs).todos.find((t) => t.title === 'Child A')!
    expect(normalizePayload(readDiskPlan(rustWs))).toEqual(normalizePayload(readDiskPlan(tsWs)))

    // Add grandchild (depth 2 — allowed), then great-grandchild (depth 3 — refused)
    const tsGrandRes = await ts.get('cmd::plan::add_todo')!(
      { title: 'Grandchild', parentId: tsChildA.id },
      CTX,
    )
    const rustGrandRes = await rustCall('cmd::plan::add_todo', rustWs, {
      title: 'Grandchild',
      parentId: rustChildA.id,
    })
    assertPairParity(tsGrandRes, rustGrandRes)

    const tsGrand = readDiskPlan(tsWs).todos.find((t) => t.title === 'Grandchild')!
    const rustGrand = readDiskPlan(rustWs).todos.find((t) => t.title === 'Grandchild')!
    const tsTooDeep = await ts.get('cmd::plan::add_todo')!(
      { title: 'Too deep', parentId: tsGrand.id },
      CTX,
    )
    const rustTooDeep = await rustCall('cmd::plan::add_todo', rustWs, {
      title: 'Too deep',
      parentId: rustGrand.id,
    })
    assertPairParity(tsTooDeep, rustTooDeep)
    expect(rustTooDeep.isError).toBe(true)

    // Group update refusals & invalid status enum parity
    await runBoth('cmd::plan::update_todo', { todoId: 't1', status: 'in_progress' })
    await runBoth('cmd::plan::update_todo', { todoId: 't1', status: 'completed' })
    await runBoth('cmd::plan::update_todo', { todoId: 't1', status: 'skipped' })
    const badStatus = await runBoth('cmd::plan::update_todo', { todoId: 't2', status: 'bogus' })
    expect(badStatus.tsRes.isError).toBe(true)
    expect(badStatus.rustRes.isError).toBe(true)
    await runBoth('cmd::plan::update_todo', { todoId: 't2', status: 123 })
    await runBoth('cmd::plan::update_todo', { todoId: '   ', status: 'completed' })
    await runBoth('cmd::plan::update_todo', { todoId: 't2' })
    await runBoth('cmd::plan::update_todo', { todoId: 't2', title: '   ' })

    // Rename + stage change
    await runBoth('cmd::plan::update_todo', {
      todoId: 't2',
      title: 'Implement Rust handlers',
      stage: 'implement',
    })

    // Cascade delete t1 (removes t1 + Child A + Grandchild = 3) and renumbers t2, t3
    await runBoth('cmd::plan::delete_todo', { todoId: 't1' })
    expect(normalizePayload(readDiskPlan(rustWs))).toEqual(normalizePayload(readDiskPlan(tsWs)))

    // Closing blocked by open todos (exact openTodos list parity)
    await runBoth('cmd::plan::update', { status: 'done' })
    await runBoth('cmd::plan::update', { status: 'paused' })

    // Complete remaining two todos (t2, t3), then close, then reopen, then add_todo to reopen
    await runBoth('cmd::plan::update_todo', { todoId: 't2', status: 'completed' })
    await runBoth('cmd::plan::update_todo', { todoId: 't3', status: 'skipped' })
    await runBoth('cmd::plan::update', { status: 'done' })
    await runBoth('cmd::plan::update', { status: 'active' })
    await runBoth('cmd::plan::update', { status: 'done' })
    await runBoth('cmd::plan::add_todo', { title: 'Post-close task', mustComplete: false })
    expect(normalizePayload(readDiskPlan(rustWs))).toEqual(normalizePayload(readDiskPlan(tsWs)))

    // Clear reports cleared:true once, cleared:false on repeat, and get returns null
    const firstClear = await runBoth('cmd::plan::clear', {})
    expect(parse(firstClear.tsRes)).toEqual({ ok: true, plan: null, cleared: true })
    expect(parse(firstClear.rustRes)).toEqual({ ok: true, plan: null, cleared: true })
    const secondClear = await runBoth('cmd::plan::clear', {})
    expect(parse(secondClear.tsRes)).toEqual({ ok: true, plan: null, cleared: false })
    expect(parse(secondClear.rustRes)).toEqual({ ok: true, plan: null, cleared: false })
    await runBoth('cmd::plan::get', {})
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

  it('serializes concurrent PlanService and Rust sidecar mutations without lost updates', async () => {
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

  it('refuses tampered planDir escaping the workspace on both TS and Rust', async () => {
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
