/**
 * The shared plan rules, checked against the two shapes they must accept.
 *
 * web writes `todos.json` without `weight`, `stage` or nesting; the TUI writes
 * the same file with all three. Both must normalize to one answer for "which
 * todo is current" and "is this item closeable", or the same plan behaves
 * differently depending on which surface touched it last.
 */
import { describe, expect, it } from 'vitest'
import {
  PLAYBOOK_IDS,
  TASK_ROUTES,
  addTodo,
  buildTemplateTodos,
  currentTodo,
  deleteTodo,
  mustTodos,
  nextMustTodo,
  normalizePlan,
  planRoute,
  routeShape,
  stageOfTodo,
  updateTodo,
  type Plan,
  type PlanTodo,
  type TemplateRow,
} from '../src/index.js'

const NOW = '2026-11-09T00:00:00.000Z'

function plan(todos: PlanTodo[], patch: Partial<Plan> = {}): Plan {
  return {
    id: 'p1',
    sessionId: 's1',
    kind: 'feature',
    title: 'sample',
    objective: 'sample objective',
    status: 'active',
    todos,
    planDir: '.waw/plans/p1',
    createdAt: NOW,
    updatedAt: NOW,
    ...patch,
  }
}

function todo(
  id: string,
  order: number,
  status: PlanTodo['status'] = 'pending',
  patch: Partial<PlanTodo> = {},
): PlanTodo {
  return {
    id,
    order,
    title: `todo ${id}`,
    mustComplete: true,
    status,
    scaffoldStep: 'spec-plan',
    detailAnchor: `anchor-${id}`,
    ...patch,
  }
}

describe('the two stored shapes normalize to one answer', () => {
  // What the web runtime currently writes: no weight, no stage, no nesting.
  const webShape = plan([
    todo('a', 1, 'completed', { scaffoldStep: 'clarify-scope', detailAnchor: 'a' }),
    todo('b', 2, 'pending', { scaffoldStep: 'write-plan', detailAnchor: 'b' }),
  ])
  // What the TUI writes for the same work: explicit stages and a weight.
  const tuiShape = plan(
    [
      todo('a', 1, 'completed', {
        scaffoldStep: 'clarify-scope',
        detailAnchor: 'a',
        stage: 'locate',
      }),
      todo('b', 2, 'pending', {
        scaffoldStep: 'write-plan',
        detailAnchor: 'b',
        stage: 'locate',
      }),
    ],
    { weight: 'standard' },
  )

  it('assigns the same single current todo', () => {
    expect(currentTodo(normalizePlan(webShape).todos)?.id).toBe('b')
    expect(currentTodo(normalizePlan(tuiShape).todos)?.id).toBe('b')
  })

  it('derives the same stage from the scaffold step', () => {
    expect(stageOfTodo(webShape.todos[0]!)).toBe('locate')
    expect(stageOfTodo(tuiShape.todos[0]!)).toBe('locate')
  })
})

describe('nested plans keep one leaf current', () => {
  const nested = plan([
    todo('group', 1, 'pending', { kind: 'group', scaffoldStep: 'manual' }),
    todo('a', 2, 'completed', { parentId: 'group' }),
    todo('b', 3, 'pending', { parentId: 'group' }),
    todo('c', 4, 'pending'),
  ])

  it('never treats a group as a must-do leaf', () => {
    // `a` is a completed leaf and still counts as a must-do; the group does not.
    expect(mustTodos(nested.todos).map((t) => t.id)).toEqual(['a', 'b', 'c'])
    expect(nextMustTodo(normalizePlan(nested).todos)?.id).toBe('b')
  })

  it('refuses to close a group before its children', () => {
    expect(updateTodo(nested, { todoId: 'group', status: 'completed' })).toEqual({
      ok: false,
      error: 'close the child todos first',
    })
  })

  it('cascades a group delete and renumbers what remains', () => {
    const result = deleteTodo(nested, 'group')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.deleted).toBe(3)
    expect(result.plan.todos.map((t) => t.id)).toEqual(['c'])
    expect(result.plan.todos[0]!.order).toBe(1)
  })

  it('turns a task into a group when it gains a child', () => {
    const result = addTodo(nested, { title: 'child', parentId: 'c' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const parent = result.plan.todos.find((t) => t.id === 'c')!
    expect(parent.kind).toBe('group')
    // The new child inherits the parent's stage.
    const child = result.plan.todos.find((t) => t.parentId === 'c')!
    expect(child.stage).toBe(parent.stage)
  })
})

describe('templates and route', () => {
  it('starts a quick plan with exactly one current todo', () => {
    const todos = buildTemplateTodos('feature', 'quick')
    expect(todos.map((t) => t.scaffoldStep)).toEqual(['frame', 'change', 'verify'])
    expect(todos.map((t) => t.status)).toEqual(['in_progress', 'pending', 'pending'])
  })

  it('uses the plain feature template when no capability contributes', () => {
    const steps = (featureSteps?: readonly TemplateRow[] | null) =>
      buildTemplateTodos('feature', 'standard', featureSteps).map((t) => t.scaffoldStep)
    expect(steps()).toEqual([
      'clarify-scope',
      'blast-radius',
      'write-plan',
      'implement',
      'test-verify',
      'docs-sync',
    ])
    // A contributor that answers "nothing" gets the same template, whether it
    // says so with an empty list or with null.
    expect(steps([])).toEqual(steps())
    expect(steps(null)).toEqual(steps())
  })

  it('takes a capability’s rows for a feature plan and nothing else', () => {
    const contributed: TemplateRow[] = [
      { scaffoldStep: 'ask', title: '问清楚', stage: 'locate' },
      { scaffoldStep: 'build', title: '实现', stage: 'implement' },
      { scaffoldStep: 'prove', title: '验收', stage: 'verify' },
    ]
    expect(
      buildTemplateTodos('feature', 'standard', contributed).map((t) => t.scaffoldStep),
    ).toEqual(['ask', 'build', 'prove'])
    // A contribution is for FEATURE plans: a problem plan keeps its own shape
    // rather than inheriting rows written for another workflow.
    expect(
      buildTemplateTodos('problem', 'standard', contributed).map((t) => t.scaffoldStep),
    ).toEqual(['reproduce', 'hypothesize', 'evidence', 'fix', 'regression', 'postmortem'])
  })

  it('offers a route for every shipped chain book', () => {
    // The router is the only place a chain is chosen. A book with no route is
    // unreachable; a route naming a missing book points at nothing.
    const covered = new Set(TASK_ROUTES.map((route) => route.playbook))
    expect([...covered].sort()).toEqual([...Object.values(PLAYBOOK_IDS)].sort())
  })

  it('looks a route up by its stable id', () => {
    expect(planRoute('diagnose')?.playbook).toBe(PLAYBOOK_IDS.diagnose)
    expect(planRoute('diagnose')?.kind).toBe('problem')
    expect(planRoute('verify')?.playbook).toBe(PLAYBOOK_IDS.verifyRelease)
    expect(planRoute('preflight-audit')?.playbook).toBe(PLAYBOOK_IDS.preflightAudit)
    expect(planRoute('preflight-audit')?.weight).toBe('standard')
    expect(planRoute('nope')).toBeUndefined()
    // Ids are the lookup key, so they must be unique.
    expect(new Set(TASK_ROUTES.map((route) => route.id)).size).toBe(TASK_ROUTES.length)
  })

  it('leaves the kind to the turn when the chain does not depend on it', () => {
    expect(routeShape(planRoute('verify')!)).toEqual({ weight: 'quick' })
    expect(routeShape(planRoute('diagnose')!)).toEqual({ kind: 'problem', weight: 'standard' })
  })
})
