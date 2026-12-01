/**
 * The guards around automatic bootstrap. Each case here is a way the feature
 * could mount a tree somewhere it must not: a plain local project (opening one
 * must not convert it), the default project (no directory), a remote project,
 * an archived one, or twice within a minute.
 */
import { describe, expect, it } from 'vitest'
import { BOOTSTRAP_COOLDOWN_MS, bootstrapDecision, isTreeProject } from './bootstrap-policy'

const project = (
  over: Partial<{ kind: 'local' | 'remote' | 'tree'; location: string; archived: boolean }> = {},
) => ({
  kind: 'local' as const,
  location: '/home/me/app',
  archived: false,
  ...over,
})

const tree = (over: Parameters<typeof project>[0] = {}) => project({ kind: 'tree', ...over })

describe('bootstrapDecision', () => {
  it('refuses a plain local project on every automatic trigger', () => {
    for (const trigger of ['hydrate', 'open', 'create'] as const) {
      expect(bootstrapDecision({ project: project(), trigger, isRunning: false, now: 0 })).toEqual({
        run: false,
        reason: 'not-tree',
      })
    }
  })

  it('runs for a tree project with a directory', () => {
    expect(
      bootstrapDecision({ project: tree(), trigger: 'open', isRunning: false, now: 0 }),
    ).toEqual({ run: true })
  })

  it('converts a local project only when the user asked for it', () => {
    expect(
      bootstrapDecision({ project: project(), trigger: 'convert', isRunning: false, now: 0 }),
    ).toEqual({ run: true })
  })

  it('refuses the default project, which has no directory of its own', () => {
    expect(
      bootstrapDecision({
        project: tree({ location: '  ' }),
        trigger: 'open',
        isRunning: false,
        now: 0,
      }),
    ).toEqual({ run: false, reason: 'default' })
  })

  it('refuses remote projects: the timeline is local-only', () => {
    expect(
      bootstrapDecision({
        project: project({ kind: 'remote' }),
        trigger: 'open',
        isRunning: false,
        now: 0,
      }),
    ).toEqual({ run: false, reason: 'remote' })
  })

  it('skips an archived project unless the user asks by hand', () => {
    expect(
      bootstrapDecision({
        project: tree({ archived: true }),
        trigger: 'hydrate',
        isRunning: false,
        now: 0,
      }),
    ).toEqual({ run: false, reason: 'archived' })
    expect(
      bootstrapDecision({
        project: tree({ archived: true }),
        trigger: 'manual',
        isRunning: false,
        now: 0,
      }),
    ).toEqual({ run: true })
  })

  it('never races a live run', () => {
    expect(
      bootstrapDecision({ project: tree(), trigger: 'open', isRunning: true, now: 0 }),
    ).toEqual({ run: false, reason: 'busy' })
  })

  it('cooldowns repeated automatic triggers but not manual repairs', () => {
    const lastAttemptAt = 1_000
    const now = lastAttemptAt + BOOTSTRAP_COOLDOWN_MS - 1
    expect(
      bootstrapDecision({
        project: tree(),
        trigger: 'hydrate',
        isRunning: false,
        lastAttemptAt,
        now,
      }),
    ).toEqual({ run: false, reason: 'cooldown' })
    expect(
      bootstrapDecision({
        project: tree(),
        trigger: 'repair-retry',
        isRunning: false,
        lastAttemptAt,
        now,
      }),
    ).toEqual({ run: true })
    expect(
      bootstrapDecision({
        project: tree(),
        trigger: 'idle-retry',
        isRunning: false,
        lastAttemptAt,
        now,
      }),
    ).toEqual({ run: true })
  })
})

describe('isTreeProject', () => {
  it('accepts only a tree project with a location', () => {
    expect(isTreeProject(tree())).toBe(true)
    expect(isTreeProject(tree({ location: '' }))).toBe(false)
    expect(isTreeProject(project())).toBe(false)
    expect(isTreeProject(null)).toBe(false)
  })
})
