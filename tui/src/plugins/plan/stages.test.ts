/**
 * The stage column: every todo knows which of the three books it needs.
 *
 * Two properties matter and are easy to break by editing a template: every
 * template row carries a stage, and every stage has a shipped book. The first is
 * asserted through the real tools (a template edit that forgets `stage` fails
 * here), the second against the `skills/` directory itself.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  PLAN_CONSTRUCTION_SKILL_IDS,
  PLAN_SKILL_BY_SCAFFOLD,
  SPEC_SKILL_BY_SCAFFOLD,
  SPEC_TOOL_BY_SCAFFOLD,
  STAGE_BY_SCAFFOLD,
  STAGE_SKILL_IDS,
  stageOfTodo,
  stageSkillId,
} from './stages.js'
import { summaryForModel } from './tools.js'
import { DEEP_ROWS, PLAN_TEMPLATES, QUICK_TEMPLATE, createPlanService } from './service.js'
import {
  readPlan,
  type Plan,
  type PlanKind,
  type PlanTodoStatus,
  type PlanWeight,
} from './store.js'
import { SPEC_PLAN_STEPS } from '../spec/plan-steps.js'
import { existsSync } from 'node:fs'
import { resolveBuiltinSkillsSource } from '../../plugin-hub/skill-book/builtin.js'
import type { CallToolResult } from '../../agent/types.js'

function text(res: CallToolResult): string {
  const first = res.content[0]
  return first && first.type === 'text' ? first.text : ''
}

function json(res: CallToolResult): Record<string, unknown> {
  return JSON.parse(text(res)) as Record<string, unknown>
}

async function setup(opts: { spec?: boolean } = {}): Promise<{
  dir: string
  call: (name: string, args: Record<string, unknown>) => Promise<CallToolResult>
}> {
  const dir = mkdtempSync(join(tmpdir(), 'waw-stages-'))
  // Plan mode names no capability by default; these tests opt into the spec
  // contribution when they are about its books, exactly as the plugin does.
  const service = createPlanService(dir, undefined, {
    featureSteps: () => (opts.spec ? SPEC_PLAN_STEPS : null),
  })
  return {
    dir,
    call: async (name, args) => {
      if (name === 'cmd::plan::create') {
        const res = await service.create({
          objective: String(args.objective ?? ''),
          ...(args.kind ? { kind: args.kind as PlanKind } : {}),
          ...(args.weight ? { weight: args.weight as PlanWeight } : {}),
          ...(typeof args.title === 'string' ? { title: args.title } : {}),
        })
        if (!res.ok) return { content: [{ type: 'text', text: res.error }], isError: true }
        return { content: [{ type: 'text', text: JSON.stringify(summaryForModel(res.plan)) }] }
      }
      if (name === 'cmd::plan::update_todo') {
        const res = await service.updateTodo({
          todoId: String(args.todoId ?? ''),
          ...(args.status ? { status: args.status as PlanTodoStatus } : {}),
          ...(typeof args.title === 'string' ? { title: args.title } : {}),
        })
        if (!res.ok) return { content: [{ type: 'text', text: res.error }], isError: true }
        return { content: [{ type: 'text', text: JSON.stringify(summaryForModel(res.plan)) }] }
      }
      throw new Error(`unexpected tool: ${name}`)
    },
  }
}

type Current = { id: string; stage?: string; skill?: string; scaffoldStep: string }

describe('plan stages', () => {
  it('gives every template row a stage that the scaffold table agrees with', async () => {
    for (const kind of ['project', 'feature', 'problem'] as const) {
      const { dir, call } = await setup()
      await call('cmd::plan::create', { objective: 'x', kind })
      const plan = (await readPlan(dir)) as Plan
      expect(plan.todos.length).toBe(PLAN_TEMPLATES[kind].length)
      for (const todo of plan.todos) {
        expect(todo.stage, `${kind}/${todo.scaffoldStep}`).toBeDefined()
        expect(STAGE_BY_SCAFFOLD[todo.scaffoldStep]).toBe(todo.stage)
      }
    }
  })

  it('keeps every weight strictly locate → implement → verify', async () => {
    const rank = { locate: 0, implement: 1, verify: 2 } as const
    for (const weight of ['quick', 'standard', 'deep'] as const) {
      for (const kind of ['project', 'feature', 'problem'] as const) {
        // With the spec contribution on, a feature plan starts from seven rows
        // that carry no deep row, so all three are inserted. The plain template
        // already has `blast-radius`; service.test.ts pins that case.
        const { dir, call } = await setup({ spec: true })
        await call('cmd::plan::create', { objective: 'x', kind, weight })
        const plan = (await readPlan(dir)) as Plan
        expect(plan.weight).toBe(weight)
        const base = kind === 'feature' ? SPEC_PLAN_STEPS.length : PLAN_TEMPLATES[kind].length
        expect(plan.todos.length).toBe(
          weight === 'quick' ? QUICK_TEMPLATE.length : base + (weight === 'deep' ? 3 : 0),
        )
        let previous = -1
        for (const todo of plan.todos) {
          expect(todo.stage, `${weight}/${kind}/${todo.scaffoldStep}`).toBeDefined()
          const stage = todo.stage ?? 'locate'
          expect(rank[stage], `${weight}/${kind}/${todo.scaffoldStep}`).toBeGreaterThanOrEqual(
            previous,
          )
          previous = rank[stage]
        }
      }
    }
  })

  it('gives a quick plan three steps and the frame book', async () => {
    const { dir, call } = await setup()
    const res = json(
      await call('cmd::plan::create', {
        objective: '把开关默认值改成开',
        kind: 'feature',
        weight: 'quick',
      }),
    ) as { plan: { weight: string; currentTodo: Current } }
    expect(res.plan.weight).toBe('quick')
    // The summary no longer repeats a chain book derived from kind/weight (the
    // prompt router owns that choice), and the create result no longer names a
    // second construction book: one route + one stage is the whole contract.
    expect(res.plan).not.toHaveProperty('playbook')
    expect(res).not.toHaveProperty('construction')
    expect(res.plan.currentTodo.scaffoldStep).toBe('frame')
    expect(res.plan.currentTodo.stage).toBe('locate')
    expect(res.plan.currentTodo.skill).toBe('waw-plan-frame')
    const plan = (await readPlan(dir)) as Plan
    expect(plan.todos.map((t) => t.scaffoldStep)).toEqual(QUICK_TEMPLATE.map((r) => r.scaffoldStep))
    // A quick plan must not pull in the spec workflow.
    expect(plan.todos.some((t) => t.scaffoldStep.startsWith('spec-'))).toBe(false)
  })

  it('inserts the deep rows inside their own stages', async () => {
    for (const kind of ['project', 'feature', 'problem'] as const) {
      const { dir, call } = await setup({ spec: true })
      await call('cmd::plan::create', { objective: 'x', kind, weight: 'deep' })
      const plan = (await readPlan(dir)) as Plan
      const index = (step: string) => plan.todos.findIndex((t) => t.scaffoldStep === step)
      expect(index(DEEP_ROWS.blastRadius.scaffoldStep)).toBeGreaterThanOrEqual(0)
      expect(index(DEEP_ROWS.observability.scaffoldStep)).toBeGreaterThanOrEqual(0)
      expect(index(DEEP_ROWS.rollback.scaffoldStep)).toBeGreaterThanOrEqual(0)
      // Impact before any implementation; observability after it; rollback in verify.
      expect(index(DEEP_ROWS.blastRadius.scaffoldStep)).toBeLessThan(
        plan.todos.findIndex((t) => t.stage === 'implement'),
      )
      const observability = index(DEEP_ROWS.observability.scaffoldStep)
      const lastImplementBefore = plan.todos.reduce(
        (last, todo, i) =>
          todo.stage === 'implement' && todo.scaffoldStep !== DEEP_ROWS.observability.scaffoldStep
            ? i
            : last,
        -1,
      )
      expect(observability).toBeGreaterThan(lastImplementBefore)
      expect(observability).toBeLessThan(plan.todos.findIndex((t) => t.stage === 'verify'))
      expect(plan.todos[index(DEEP_ROWS.rollback.scaffoldStep)]?.stage).toBe('verify')
    }
  })

  it('starts a feature plan on the spec book the model receives', async () => {
    const { call } = await setup({ spec: true })
    const res = json(await call('cmd::plan::create', { objective: 'x' })) as {
      plan: { currentTodo: Current }
    }
    expect(res.plan.currentTodo.stage).toBe('locate')
    expect(res.plan.currentTodo.skill).toBe('waw-spec-specify')
    expect(res.plan.currentTodo.scaffoldStep).toBe('specify')
  })

  it('moves to the next stage when the current one is closed', async () => {
    const { dir, call } = await setup({ spec: true })
    await call('cmd::plan::create', { objective: 'x', kind: 'feature' })
    const plan = (await readPlan(dir)) as Plan
    const locate = plan.todos.filter((t) => t.stage === 'locate').map((t) => t.id)
    expect(locate).toHaveLength(5)

    let last: { plan: { currentTodo: Current } } | null = null
    for (const id of locate) {
      last = json(await call('cmd::plan::update_todo', { todoId: id, status: 'completed' })) as {
        plan: { currentTodo: Current }
      }
    }
    // The very response that closes the last locate todo already points at the
    // implement book — the model never has to ask which stage it is in.
    expect(last?.plan.currentTodo.stage).toBe('implement')
    expect(last?.plan.currentTodo.skill).toBe('waw-spec-implement')
    expect(last?.plan.currentTodo.scaffoldStep).toBe('spec-implement')
  })

  it('lets the model rename a todo without losing its stage', async () => {
    const { dir, call } = await setup()
    await call('cmd::plan::create', { objective: 'x', kind: 'problem' })
    const plan = (await readPlan(dir)) as Plan
    const first = plan.todos[0]!
    await call('cmd::plan::update_todo', { todoId: first.id, title: '换个说法' })
    const after = (await readPlan(dir)) as Plan
    expect(after.todos[0]!.title).toBe('换个说法')
    expect(after.todos[0]!.stage).toBe(first.stage)
  })
})

describe('stageOfTodo — plans that predate the field', () => {
  it('derives the stage from the scaffold step', () => {
    expect(stageOfTodo({ scaffoldStep: 'reproduce' })).toBe('locate')
    expect(stageOfTodo({ scaffoldStep: 'fix' })).toBe('implement')
    expect(stageOfTodo({ scaffoldStep: 'regression' })).toBe('verify')
  })

  it('falls back to locate for an unknown step', () => {
    expect(stageOfTodo({ scaffoldStep: 'something-new' })).toBe('locate')
  })

  it('prefers an explicit stage over the scaffold step', () => {
    expect(stageOfTodo({ scaffoldStep: 'reproduce', stage: 'verify' })).toBe('verify')
  })

  it('ignores a stage value that is not one of the three', () => {
    // Old files are user-editable JSON; an unknown word must not become one.
    expect(stageOfTodo({ scaffoldStep: 'fix', stage: 'nonsense' as unknown as 'locate' })).toBe(
      'implement',
    )
  })

  it('maps every stage to a book that actually ships', () => {
    const source = resolveBuiltinSkillsSource()
    if (!source) throw new Error('the repo must ship tui/skills')
    for (const id of Object.values(STAGE_SKILL_IDS)) {
      expect(existsSync(join(source, id, 'SKILL.md')), id).toBe(true)
    }
    for (const id of Object.values(PLAN_CONSTRUCTION_SKILL_IDS)) {
      expect(existsSync(join(source, id, 'SKILL.md')), id).toBe(true)
    }
    for (const [step, id] of Object.entries(PLAN_SKILL_BY_SCAFFOLD)) {
      expect(stageSkillId({ scaffoldStep: step })).toBe(id)
    }
    expect(stageSkillId({ scaffoldStep: 'evidence' })).toBe('waw-stage-locate')
  })

  it('ships a spec book for every spec-kit step', () => {
    const source = resolveBuiltinSkillsSource()
    if (!source) throw new Error('the repo must ship tui/skills')
    for (const [step, id] of Object.entries(SPEC_SKILL_BY_SCAFFOLD)) {
      expect(existsSync(join(source, id, 'SKILL.md')), `${step} → ${id}`).toBe(true)
      expect(stageSkillId({ scaffoldStep: step })).toBe(id)
    }
    // Every spec step names the capability tool that carries that book, so the
    // continuation prompt can stop telling the model to skill::read it.
    expect(Object.keys(SPEC_TOOL_BY_SCAFFOLD).sort()).toEqual(
      Object.keys(SPEC_SKILL_BY_SCAFFOLD).sort(),
    )
  })
})
