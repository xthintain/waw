/**
 * The guards around automatic bootstrap. Each case here is a way the feature
 * could mount a tree somewhere it must not: the default project (no directory),
 * a remote project, an archived one, or twice within a minute.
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

describe('bootstrapDecision', () => {
  it('runs for a local project with a directory', () => {
    expect(
      bootstrapDecision({ project: project(), trigger: 'open', isRunning: false, now: 0 }),
    ).toEqual({ run: true })
  })

  it('refuses the default project, which has no directory of its own', () => {
    expect(
      bootstrapDecision({
        project: project({ location: '  ' }),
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
        project: project({ archived: true }),
        trigger: 'hydrate',
        isRunning: false,
        now: 0,
      }),
    ).toEqual({ run: false, reason: 'archived' })
    expect(
      bootstrapDecision({
        project: project({ archived: true }),
        trigger: 'manual',
        isRunning: false,
        now: 0,
      }),
    ).toEqual({ run: true })
  })

  it('never races a live run', () => {
    expect(
      bootstrapDecision({ project: project(), trigger: 'open', isRunning: true, now: 0 }),
    ).toEqual({ run: false, reason: 'busy' })
  })

  it('cooldowns repeated automatic triggers but not manual repairs', () => {
    const lastAttemptAt = 1_000
    const now = lastAttemptAt + BOOTSTRAP_COOLDOWN_MS - 1
    expect(
      bootstrapDecision({
        project: project(),
        trigger: 'hydrate',
        isRunning: false,
        lastAttemptAt,
        now,
      }),
    ).toEqual({ run: false, reason: 'cooldown' })
    expect(
      bootstrapDecision({
        project: project(),
        trigger: 'repair-retry',
        isRunning: false,
        lastAttemptAt,
        now,
      }),
    ).toEqual({ run: true })
    expect(
      bootstrapDecision({
        project: project(),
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
    expect(isTreeProject(project({ kind: 'tree' }))).toBe(true)
    expect(isTreeProject(project({ kind: 'tree', location: '' }))).toBe(false)
    expect(isTreeProject(project({ kind: 'local' }))).toBe(false)
    expect(isTreeProject(null)).toBe(false)
  })
})
