import type { TuiNotice } from '@waw/shared-types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  averageTokPerSec,
  EMPTY_USAGE,
  initialState,
  reducer,
  sessionOwnsRun,
  sessionUsage,
} from './store'
import type { AppState, Project, Session } from './types'

const PROJECT: Project = {
  id: 'p1',
  name: 'Workspace',
  kind: 'local',
  location: '/tmp',
  pinned: false,
  archived: false,
  createdAt: 0,
}

function makeSession(id: string): Session {
  return {
    id,
    projectId: PROJECT.id,
    title: id,
    createdAt: 0,
    updatedAt: 0,
    pinned: false,
    archived: false,
    messages: [],
    bodyLoaded: true,
    modelId: null,
    avgTokPerSec: null,
    slot: null,
    streamText: '',
    streamFading: false,
    readySurfaces: [],
    activeSurface: null,
    surfacePinned: false,
    draft: '',
  }
}

/** Two conversations, no shared run state. */
function baseState(activeSessionId = 'a'): AppState {
  return {
    ...initialState(),
    projects: [PROJECT],
    sessions: [makeSession('a'), makeSession('b')],
    activeSessionId,
    contextBySession: {},
    usageBySession: {},
  }
}

function session(state: AppState, id: string): Session {
  const found = state.sessions.find((item) => item.id === id)
  if (!found) throw new Error(`missing session ${id}`)
  return found
}

afterEach(() => {
  vi.useRealTimers()
})

describe('per-conversation run isolation', () => {
  it('lets only the run owner claim the status bar', () => {
    let state = reducer(baseState(), { type: 'running', running: true, sessionId: 'a' })
    state = reducer(state, { type: 'select-session', id: 'b' })

    // Switching chats does not hand the run over to the chat on screen.
    expect(state.activeSessionId).toBe('b')
    expect(state.runningSessionId).toBe('a')
    expect(sessionOwnsRun(state, 'a')).toBe(true)
    expect(sessionOwnsRun(state, 'b')).toBe(false)
  })

  it('keeps each conversation on its own meter', () => {
    let state = reducer(baseState(), { type: 'running', running: true, sessionId: 'a' })
    state = reducer(state, { type: 'assistant-text-append', sessionId: 'a', text: 'hello' })

    expect(sessionUsage(state, 'a').outChars).toBe(5)
    expect(sessionUsage(state, 'b')).toEqual(EMPTY_USAGE)
    expect(sessionUsage(state, 'a')).not.toBe(sessionUsage(state, 'b'))
  })

  it('ignores output a non-owning conversation never generated', () => {
    let state = reducer(baseState(), { type: 'running', running: true, sessionId: 'a' })
    state = reducer(state, { type: 'assistant-text-append', sessionId: 'b', text: 'leak' })

    expect(sessionUsage(state, 'b').outChars).toBe(0)
    expect(sessionUsage(state, 'a').outChars).toBe(0)
  })

  it('credits the finished run to its owner even when another chat is open', () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)

    let state = reducer(baseState(), { type: 'running', running: true, sessionId: 'a' })
    state = reducer(state, { type: 'assistant-text-append', sessionId: 'a', text: 'x'.repeat(40) })
    vi.setSystemTime(10_100)
    state = reducer(state, { type: 'assistant-text-append', sessionId: 'a', text: 'x'.repeat(40) })

    // 80 chars → 20 tokens over the 400ms floor → 50 tok/s.
    expect(averageTokPerSec(sessionUsage(state, 'a'))).toBeCloseTo(50)

    state = reducer(state, { type: 'select-session', id: 'b' })
    state = reducer(state, { type: 'running', running: false, sessionId: 'a' })

    // a settled; the compatibility view belongs to b, which never ran.
    expect(sessionOwnsRun(state, 'a')).toBe(false)
    expect(state.activeSessionId).toBe('b')
    expect(session(state, 'a').avgTokPerSec).toBeCloseTo(50)
    expect(session(state, 'b').avgTokPerSec).toBeNull()
  })

  it('re-announcing the same run does not reset its clock or meter', () => {
    vi.useFakeTimers()
    vi.setSystemTime(20_000)

    let state = reducer(baseState(), { type: 'running', running: true, sessionId: 'a' })
    const startedAt = state.runStartedAt
    state = reducer(state, { type: 'assistant-text-append', sessionId: 'a', text: 'abcdef' })
    state = reducer(state, { type: 'running', running: true, sessionId: 'a' })

    expect(state.runStartedAt).toBe(startedAt)
    expect(sessionUsage(state, 'a').outChars).toBe(6)
  })

  it('starts a new meter for the next run in the same conversation', () => {
    let state = reducer(baseState(), { type: 'running', running: true, sessionId: 'a' })
    state = reducer(state, { type: 'usage-metrics', sessionId: 'a', ctxUsed: 900, ctxCap: 200_000 })
    state = reducer(state, { type: 'assistant-text-append', sessionId: 'a', text: 'abcdef' })
    state = reducer(state, { type: 'running', running: false, sessionId: 'a' })

    state = reducer(state, { type: 'running', running: true, sessionId: 'a' })

    const usage = sessionUsage(state, 'a')
    expect(usage.outChars).toBe(0)
    expect(usage.genActiveMs).toBe(0)
    // Context accounting survives into the next run; generation does not.
    expect(usage.ctxUsed).toBe(900)
    expect(usage.ctxCap).toBe(200_000)
  })

  it('routes background metrics to the run and not to the visible chat', () => {
    let state = baseState('b')
    state = reducer(state, { type: 'usage-metrics', sessionId: 'a', ctxUsed: 42, ctxCap: 128_000 })
    state = reducer(state, {
      type: 'context-stats',
      sessionId: 'a',
      stats: {
        usedTokens: 1_200,
        limitTokens: 200_000,
        thresholdTokens: 150_000,
        compressed: false,
      },
    })

    expect(sessionUsage(state, 'a').ctxUsed).toBe(1_200)
    expect(sessionUsage(state, 'a').ctxCap).toBe(200_000)
    expect(sessionUsage(state, 'b')).toEqual(EMPTY_USAGE)
    expect(state.contextBySession.b).toBeUndefined()
    expect(state.contextBySession.a?.usedTokens).toBe(1_200)
  })

  it('runs two conversations at once without settling the other', () => {
    let state = baseState('a')
    state = reducer(state, { type: 'running', running: true, sessionId: 'a' })
    state = reducer(state, { type: 'running', running: true, sessionId: 'b' })

    expect(sessionOwnsRun(state, 'a')).toBe(true)
    expect(sessionOwnsRun(state, 'b')).toBe(true)

    // Settling a must leave b running — the regression this map exists for.
    state = reducer(state, { type: 'running', running: false, sessionId: 'a' })
    expect(sessionOwnsRun(state, 'a')).toBe(false)
    expect(sessionOwnsRun(state, 'b')).toBe(true)
  })

  it('keeps the active view honest when a background chat starts', () => {
    let state = baseState('a')
    state = reducer(state, { type: 'running', running: true, sessionId: 'b' })
    // b is not the visible conversation: its run must not paint a's status bar.
    expect(sessionOwnsRun(state, 'a')).toBe(false)
    expect(sessionOwnsRun(state, 'b')).toBe(true)
    expect(state.runsBySession.b?.startedAt).toBeGreaterThan(0)
  })

  it('moves meter, stats and ownership when the host rebases the id', () => {
    let state = reducer(baseState(), { type: 'running', running: true, sessionId: 'a' })
    state = reducer(state, {
      type: 'context-stats',
      sessionId: 'a',
      stats: {
        usedTokens: 120,
        limitTokens: 200_000,
        thresholdTokens: 150_000,
        compressed: false,
      },
    })
    state = reducer(state, { type: 'rebase-session-id', fromId: 'a', toId: 'host-a' })

    expect(state.activeSessionId).toBe('host-a')
    expect(state.runsBySession['host-a']).toBeTruthy()
    expect(state.runsBySession.a).toBeUndefined()
    expect(sessionOwnsRun(state, 'host-a')).toBe(true)
    expect(sessionOwnsRun(state, 'a')).toBe(false)
    expect(sessionUsage(state, 'host-a').ctxUsed).toBe(120)
    expect(state.usageBySession.a).toBeUndefined()
    expect(state.contextBySession.a).toBeUndefined()
    expect(state.contextBySession['host-a']?.usedTokens).toBe(120)
  })
})

describe('run summary (web run status parity)', () => {
  it('keeps a failed outcome when run_ended later reports done', () => {
    // The host emits `error` before `run_ended`; a generic "done" must not
    // overwrite the failure the user was just shown.
    let state = reducer(baseState(), { type: 'run-outcome', sessionId: 'a', outcome: 'error' })
    state = reducer(state, { type: 'run-outcome', sessionId: 'a', outcome: 'done' })

    expect(state.lastRun).toEqual({ sessionId: 'a', outcome: 'error', elapsedMs: null })
  })

  it('keeps the host wall clock across the terminal outcome', () => {
    let state = reducer(baseState(), { type: 'run-timing', sessionId: 'a', elapsedMs: 1_200 })
    state = reducer(state, { type: 'run-outcome', sessionId: 'a', outcome: 'interrupted' })

    expect(state.lastRun).toEqual({ sessionId: 'a', outcome: 'interrupted', elapsedMs: 1_200 })
  })

  it('starts the next run with no stale outcome', () => {
    let state = reducer(baseState(), { type: 'run-outcome', sessionId: 'a', outcome: 'error' })
    state = reducer(state, { type: 'running', running: true, sessionId: 'a' })

    expect(state.lastRun).toBeNull()
  })

  it('keeps one conversation’s summary out of another’s status bar', () => {
    const state = reducer(baseState('b'), { type: 'run-outcome', sessionId: 'a', outcome: 'error' })
    // The state keeps it per session; RunStatus only paints a matching id.
    expect(state.lastRun?.sessionId).toBe('a')
    expect(state.activeSessionId).toBe('b')
  })
})

describe('run status trail', () => {
  const steps = (state: AppState, id: string): string[] =>
    (state.runTrailBySession[id] ?? []).map((step) => step.label)

  it('records a step once even when the same phase repeats', () => {
    let state = reducer(baseState(), { type: 'run-trail-push', sessionId: 'a', label: 'thinking' })
    state = reducer(state, { type: 'run-trail-push', sessionId: 'a', label: 'thinking' })
    state = reducer(state, { type: 'run-trail-push', sessionId: 'a', label: '读取文件' })

    expect(steps(state, 'a')).toEqual(['thinking', '读取文件'])
  })

  it('keeps a conversation’s trail when another chat is selected', () => {
    let state = reducer(baseState(), { type: 'run-trail-push', sessionId: 'a', label: 'thinking' })
    state = reducer(state, { type: 'run-trail-push', sessionId: 'a', label: '读取文件' })
    state = reducer(state, { type: 'select-session', id: 'b' })
    state = reducer(state, { type: 'select-session', id: 'a' })

    expect(steps(state, 'a')).toEqual(['thinking', '读取文件'])
    expect(steps(state, 'b')).toEqual([])
  })

  it('moves a conversation’s trail when its id is rebound', () => {
    let state = reducer(baseState(), { type: 'run-trail-push', sessionId: 'a', label: 'thinking' })
    state = reducer(state, { type: 'run-outcome', sessionId: 'a', outcome: 'done' })
    state = reducer(state, { type: 'rebase-session-id', fromId: 'a', toId: 'c' })

    expect(steps(state, 'c')).toEqual(['thinking'])
    expect(state.runTrailBySession.a).toBeUndefined()
    expect(state.lastRun?.sessionId).toBe('c')
  })

  it('settles the step a finished tool closes, with the kernel’s duration', () => {
    let state = reducer(baseState(), {
      type: 'run-trail-push',
      sessionId: 'a',
      label: '执行命令',
      callId: 'c1',
    })
    expect(state.runTrailBySession.a![0]!.startedAt).toBeTypeOf('number')

    state = reducer(state, {
      type: 'run-trail-settle',
      sessionId: 'a',
      callId: 'c1',
      durationMs: 61_000,
    })
    expect(state.runTrailBySession.a![0]!.endedAt).toBeTypeOf('number')
    // The kernel's own measurement wins over the client-side clock.
    expect(state.runTrailBySession.a![0]!.durationMs).toBe(61_000)
  })

  it('keeps two identical tool labels apart but drops a replayed call', () => {
    let state = reducer(baseState(), {
      type: 'run-trail-push',
      sessionId: 'a',
      label: '执行命令',
      callId: 'c1',
    })
    state = reducer(state, {
      type: 'run-trail-settle',
      sessionId: 'a',
      callId: 'c1',
      durationMs: 1_200,
    })
    // Replaying the same call must not append its step again…
    state = reducer(state, {
      type: 'run-trail-push',
      sessionId: 'a',
      label: '执行命令',
      callId: 'c1',
    })
    // …but a second real call with the same label is its own step.
    state = reducer(state, {
      type: 'run-trail-push',
      sessionId: 'a',
      label: '执行命令',
      callId: 'c2',
    })

    expect(steps(state, 'a')).toEqual(['执行命令', '执行命令'])
  })

  it('closes an in-flight step when the run ends mid-tool', () => {
    let state = reducer(baseState(), { type: 'running', running: true, sessionId: 'a' })
    state = reducer(state, {
      type: 'run-trail-push',
      sessionId: 'a',
      label: '执行命令',
      callId: 'c1',
    })
    state = reducer(state, { type: 'running', running: false, sessionId: 'a' })

    expect(state.runTrailBySession.a![0]!.endedAt).toBeTypeOf('number')
  })

  it('starts a new trail only for the conversation whose run begins', () => {
    let state = reducer(baseState(), { type: 'run-trail-push', sessionId: 'a', label: 'thinking' })
    state = reducer(state, { type: 'run-trail-push', sessionId: 'b', label: '读取文件' })
    state = reducer(state, { type: 'running', running: true, sessionId: 'a' })

    expect(steps(state, 'a')).toEqual([])
    expect(steps(state, 'b')).toEqual(['读取文件'])
  })
})

describe('assistant lifecycle notices', () => {
  function textOf(state: AppState, id: string): string {
    return session(state, id).messages.at(-1)?.text ?? ''
  }

  function noticesOf(state: AppState, id: string): TuiNotice[] {
    return session(state, id).messages.at(-1)?.notices ?? []
  }

  it('upserts a structured error notice without touching body text', () => {
    let state = reducer(baseState(), {
      type: 'assistant-text-append',
      sessionId: 'a',
      text: 'halo',
    })
    const notice: TuiNotice = {
      key: 'err-1',
      kind: 'llm-error',
      severity: 'error',
      title: '运行失败',
      data: { error: 'boom' },
      at: 1,
      final: true,
    }
    state = reducer(state, { type: 'notice-upsert', sessionId: 'a', notice })
    state = reducer(state, { type: 'notice-upsert', sessionId: 'a', notice })

    expect(textOf(state, 'a')).toBe('halo')
    expect(textOf(state, 'a')).not.toContain('（错误）')
    expect(textOf(state, 'a')).not.toContain('[错误]')
    expect(noticesOf(state, 'a')).toHaveLength(1)
    expect(noticesOf(state, 'a')[0]).toMatchObject({ key: 'err-1', kind: 'llm-error' })
  })

  it('merges the interruption notice from an event with the kernel meta notice', () => {
    let state = reducer(baseState(), {
      type: 'assistant-text-append',
      sessionId: 'a',
      text: 'halo',
    })
    state = reducer(state, {
      type: 'notice-upsert',
      sessionId: 'a',
      notice: {
        key: 'run-interrupted:meta',
        kind: 'run-interrupted',
        severity: 'info',
        title: '已中断',
        data: { error: 'aborted' },
        at: 1,
        final: true,
      },
    })
    state = reducer(state, {
      type: 'notice-upsert',
      sessionId: 'a',
      notice: {
        key: 'interrupt:event',
        kind: 'run-interrupted',
        severity: 'info',
        title: '已中断',
        data: { reason: 'user_interrupt' },
        at: 2,
        final: true,
      },
    })

    const notices = noticesOf(state, 'a')
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatchObject({
      key: 'run-interrupted:meta',
      kind: 'run-interrupted',
      data: { reason: 'user_interrupt' },
    })
    expect(textOf(state, 'a')).toBe('halo')
    expect(textOf(state, 'a')).not.toContain('已中断')
  })

  it('opens a fresh assistant bubble when a notice lands after a user turn', () => {
    let state = reducer(baseState(), {
      type: 'user',
      sessionId: 'a',
      id: 'u1',
      text: 'hi',
    })
    state = reducer(state, {
      type: 'notice-upsert',
      sessionId: 'a',
      notice: {
        key: 'local-1',
        kind: 'local',
        severity: 'warn',
        title: '消息未发送',
        at: 1,
      },
    })
    const messages = session(state, 'a').messages
    expect(messages.at(-1)?.role).toBe('assistant')
    expect(messages.at(-1)?.notices?.[0]?.key).toBe('local-1')
    expect(messages.at(-1)?.text).toBe('')
  })
})
