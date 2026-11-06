import { describe, expect, it } from 'vitest'
import type { Plan } from '../plan-goal/store.js'
import { playbookForPlan, PLAYBOOK_IDS } from './playbooks.js'
import { summaryForModel } from './tools.js'

describe('playbookForPlan', () => {
  it('sends quick plans to deliver whatever the kind', () => {
    expect(playbookForPlan('feature', 'quick')).toBe(PLAYBOOK_IDS.deliver)
    expect(playbookForPlan('problem', 'quick')).toBe(PLAYBOOK_IDS.deliver)
    expect(playbookForPlan('project', 'quick')).toBe(PLAYBOOK_IDS.deliver)
  })

  it('sends problem plans to diagnose, including deep ones', () => {
    expect(playbookForPlan('problem', 'standard')).toBe(PLAYBOOK_IDS.diagnose)
    // Deep adds blast-radius/observability/rollback rows, not a different
    // discipline: the incident chain still owns the work.
    expect(playbookForPlan('problem', 'deep')).toBe(PLAYBOOK_IDS.diagnose)
  })

  it('sends standard feature plans to deliver and deep ones to deep-change', () => {
    expect(playbookForPlan('feature', 'standard')).toBe(PLAYBOOK_IDS.deliver)
    expect(playbookForPlan('feature', 'deep')).toBe(PLAYBOOK_IDS.deepChange)
  })

  it('sends standard project plans to build-spec and deep ones to deep-change', () => {
    expect(playbookForPlan('project', 'standard')).toBe(PLAYBOOK_IDS.buildSpec)
    expect(playbookForPlan('project', 'deep')).toBe(PLAYBOOK_IDS.deepChange)
  })

  it('defaults the weight to standard, matching the plan service', () => {
    expect(playbookForPlan('feature')).toBe(PLAYBOOK_IDS.deliver)
    expect(playbookForPlan('project')).toBe(PLAYBOOK_IDS.buildSpec)
    expect(playbookForPlan('problem')).toBe(PLAYBOOK_IDS.diagnose)
  })
})

describe('summaryForModel playbook', () => {
  const plan = (kind: Plan['kind'], weight?: Plan['weight']): Plan => ({
    id: 'p1',
    sessionId: 's1',
    kind,
    ...(weight ? { weight } : {}),
    title: 'T',
    objective: 'o',
    status: 'active',
    todos: [],
    planDir: '.waw/plans/s1',
    createdAt: 't',
    updatedAt: 't',
  })

  it('carries the derived playbook on every plan summary', () => {
    const summary = summaryForModel(plan('problem', 'standard')) as {
      plan: { playbook: string }
    }
    expect(summary.plan.playbook).toBe(PLAYBOOK_IDS.diagnose)
  })

  it('reads a legacy plan with no weight as standard', () => {
    const summary = summaryForModel(plan('project')) as { plan: { playbook: string } }
    expect(summary.plan.playbook).toBe(PLAYBOOK_IDS.buildSpec)
  })
})
