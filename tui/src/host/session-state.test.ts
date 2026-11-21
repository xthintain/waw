/**
 * What a client is handed the moment it connects.
 *
 * Plans and goals are persisted per session, so a snapshot must (a) address
 * every frame to the session it belongs to, (b) skip what is not a state to
 * restore (cleared, half-written, foreign files) and (c) survive a workspace
 * that never had either directory.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { sessionStateFrames } from './session-state.js'

const roots: string[] = []

function workspace(): { root: string; plans: string; goals: string } {
  const root = mkdtempSync(join(tmpdir(), 'waw-session-state-'))
  roots.push(root)
  const plans = join(root, '.waw', 'plans')
  const goals = join(root, '.waw', 'goals')
  mkdirSync(plans, { recursive: true })
  mkdirSync(goals, { recursive: true })
  return { root, plans, goals }
}

function writeJson(dir: string, name: string, body: unknown): void {
  writeFileSync(join(dir, name), JSON.stringify(body), 'utf8')
}

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

describe('sessionStateFrames', () => {
  it('addresses each plan and goal to its own session', async () => {
    const { root, plans, goals } = workspace()
    writeJson(plans, 's1.json', {
      id: 'p1',
      sessionId: 's1',
      status: 'active',
      title: 'One',
      todos: [],
      updatedAt: '2026-01-01T00:00:00.000Z',
    })
    writeJson(goals, 's2.json', {
      objective: 'ship it',
      status: 'active',
      updatedAt: '2026-01-01T00:00:00.000Z',
    })

    const frames = await sessionStateFrames(root)

    expect(frames).toHaveLength(2)
    const plan = frames.find((f) => f.type === 'plan_updated')
    const goal = frames.find((f) => f.type === 'goal_updated')
    expect(plan && 'sessionId' in plan ? plan.sessionId : null).toBe('s1')
    expect(plan && 'plan' in plan ? plan.plan?.title : null).toBe('One')
    // The goal file is named by session: the object itself carries no id.
    expect(goal && 'sessionId' in goal ? goal.sessionId : null).toBe('s2')
    expect(goal && 'goal' in goal ? goal.goal?.objective : null).toBe('ship it')
  })

  it('omits cleared, unreadable and non-plan files', async () => {
    const { root, plans, goals } = workspace()
    writeJson(plans, 'active.json', {
      sessionId: 'active',
      status: 'active',
      todos: [],
      updatedAt: '2026-01-01T00:00:00.000Z',
    })
    writeJson(plans, 'cleared.json', { sessionId: 'cleared', status: 'cleared', todos: [] })
    writeFileSync(join(plans, 'broken.json'), '{ not json', 'utf8')
    writeFileSync(join(plans, 'notes.txt'), 'ignore me', 'utf8')
    writeJson(plans, 'no-todos.json', { sessionId: 'no-todos', status: 'active' })
    writeJson(goals, 'cleared-goal.json', { objective: 'x', status: 'cleared' })

    const frames = await sessionStateFrames(root)

    expect(frames).toHaveLength(1)
    expect(frames[0]?.type).toBe('plan_updated')
  })

  it('sends one frame per persisted report block', async () => {
    const { root } = workspace()
    const reports = join(root, '.waw', 'reports')
    mkdirSync(reports, { recursive: true })
    // Blocks are stored per file, so the block itself has no session id — the
    // snapshot has to lend it one, or a client drops the block as unattached.
    writeJson(reports, 's3.json', {
      version: 1,
      sessionId: 's3',
      reports: [
        {
          id: 'build',
          title: 'Build',
          status: 'running',
          createdAt: 1,
          updatedAt: 2,
        },
      ],
    })

    const frames = await sessionStateFrames(root)

    expect(frames).toHaveLength(1)
    expect(frames[0]).toMatchObject({
      type: 'report_updated',
      sessionId: 's3',
      report: { id: 'build', sessionId: 's3', status: 'running' },
    })
  })

  it('sends the end-of-turn choices for their conversation', async () => {
    const { root } = workspace()
    const suggestions = join(root, '.waw', 'suggestions')
    mkdirSync(suggestions, { recursive: true })
    writeJson(suggestions, 's5.json', {
      version: 1,
      sessionId: 's5',
      prompt: '发布吗？',
      options: [{ label: '发布' }, { label: '不发布' }],
      updatedAt: 5,
    })

    const frames = await sessionStateFrames(root)

    expect(frames).toHaveLength(1)
    expect(frames[0]).toMatchObject({
      type: 'suggestions',
      sessionId: 's5',
      suggestion: { prompt: '发布吗？', updatedAt: 5 },
    })
  })

  it('reports a design tree through the module service when one is given', async () => {
    // The file still says `running`; only the service knows the run died with
    // the previous process. The snapshot must carry the service's repair, or
    // every reconnect shows "验证中" and the user cannot close the tree.
    const { root } = workspace()
    const design = join(root, '.waw', 'design')
    mkdirSync(design, { recursive: true })
    writeJson(design, 's6.json', {
      id: 't1',
      sessionId: 's6',
      title: '项目',
      status: 'active',
      revision: 3,
      nodes: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      verification: {
        status: 'running',
        at: '2026-01-01T00:00:00.000Z',
        revision: 3,
        checked: 0,
        issues: [],
      },
    })

    const frames = await sessionStateFrames(root, async (sessionId) => {
      expect(sessionId).toBe('s6')
      return {
        id: 't1',
        sessionId: 's6',
        title: '项目',
        status: 'active',
        revision: 3,
        nodes: [],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        verification: {
          status: 'failed',
          at: '2026-01-01T00:00:00.000Z',
          revision: 3,
          checked: 0,
          issues: [],
        },
      }
    })

    expect(frames).toHaveLength(1)
    expect(frames[0]).toMatchObject({
      type: 'design_tree_updated',
      sessionId: 's6',
      tree: { verification: { status: 'failed' } },
    })
  })

  it('is empty when the workspace has no state directories', async () => {
    const root = mkdtempSync(join(tmpdir(), 'waw-session-state-empty-'))
    roots.push(root)
    await expect(sessionStateFrames(root)).resolves.toEqual([])
  })
})
