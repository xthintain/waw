import { describe, expect, it } from 'vitest'
import { snapshotSessionPlan } from './snapshot-eligibility'

const projects = [
  { id: 'default', name: '默认项目', kind: 'local' as const, location: '' },
  { id: 'p-local', name: 'web-agent', kind: 'local' as const, location: '/home/u/web-agent' },
  { id: 'p-other', name: 'other', kind: 'local' as const, location: '/home/u/other' },
  { id: 'p-remote', name: 'northlab', kind: 'remote' as const, location: 'ssh://lab/home/u' },
]
const target = projects[1]!

describe('snapshotSessionPlan', () => {
  it('accepts a conversation already in the project', () => {
    expect(snapshotSessionPlan({ projectId: 'p-local' }, target, projects)).toEqual({
      ok: true,
      adopt: false,
    })
  })

  it('adopts a conversation still in the default project', () => {
    // The host's rule is the working directory: 默认项目 has none of its own, so
    // the snapshot claims the conversation for this project's root.
    expect(snapshotSessionPlan({ projectId: 'default' }, target, projects)).toEqual({
      ok: true,
      adopt: true,
    })
    expect(snapshotSessionPlan({ projectId: 'gone' }, target, projects)).toEqual({
      ok: true,
      adopt: true,
    })
  })

  it('refuses a conversation bound to another local project', () => {
    const plan = snapshotSessionPlan({ projectId: 'p-other' }, target, projects)
    expect(plan.ok).toBe(false)
    expect(plan.ok ? '' : plan.reason).toContain('other')
  })

  it('refuses a remote conversation and a missing one', () => {
    expect(snapshotSessionPlan({ projectId: 'p-remote' }, target, projects).ok).toBe(false)
    expect(snapshotSessionPlan(null, target, projects).ok).toBe(false)
  })
})
