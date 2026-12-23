// Direct Rust contract tests for `cmd::goal::*`. Asserts the full goal state
// machine, first-update seeding, length cap, cleared/remainingTokens handling,
// corrupt-file quarantine, `.waw/goals/<session>.json` disk schema, and
// cross-process concurrency locking directly against `waw-tools`.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { CallToolResult } from '../src/agent/types.js'
import { WawTools, resolveWawToolsBinary } from '../src/host/native-tools/waw-tools.js'
import { writeGoal, type Goal } from '../src/plugins/goal/store.js'

const binary = resolveWawToolsBinary()
const root = mkdtempSync(join(tmpdir(), 'waw-goal-'))
const rustRoot = join(root, 'rust')
let client: WawTools | null = null

function parse(result: CallToolResult): unknown {
  const text = result.content.find((block) => block.type === 'text')?.text
  if (!text) return null
  if (result.isError === true) return text
  return JSON.parse(text) as unknown
}

function readDiskGoal(rootDir: string): Goal | null {
  const path = join(rootDir, '.waw', 'goals', 's1.json')
  if (!existsSync(path)) return null
  return JSON.parse(readFileSync(path, 'utf8')) as Goal
}

async function rustCall(
  name: string,
  args: Record<string, unknown>,
  workspace = rustRoot,
): Promise<CallToolResult> {
  if (!client) throw new Error('waw-tools binary not built')
  return client.call(
    name,
    { ...args, __sessionId: 's1' },
    { workspaceRoot: workspace, timeoutMs: 60_000 },
  )
}

beforeAll(() => {
  mkdirSync(rustRoot, { recursive: true })
  client = binary ? new WawTools(binary) : null
})

afterAll(() => {
  client?.close()
  rmSync(root, { recursive: true, force: true })
})

describe.skipIf(!binary)('cmd::goal::* contract', () => {
  it('enforces error transitions when no goal exists yet', async () => {
    expect(parse(await rustCall('cmd::goal::get', {}))).toEqual({ goal: null })

    const noClarify = await rustCall('cmd::goal::update', { status: 'awaiting_confirm' })
    expect(noClarify.isError).toBe(true)
    expect(parse(noClarify)).toBe('awaiting_confirm requires clarifiedObjective')

    const noActivate = await rustCall('cmd::goal::control', { action: 'activate' })
    expect(noActivate.isError).toBe(true)
    expect(parse(noActivate)).toBe('activate requires an existing goal (clarify first)')

    const noComplete = await rustCall('cmd::goal::update', { status: 'complete' })
    expect(noComplete.isError).toBe(true)
    expect(parse(noComplete)).toBe('no active goal to complete')

    const badStatus = await rustCall('cmd::goal::update', { status: 'nope' })
    expect(badStatus.isError).toBe(true)
    expect(parse(badStatus)).toBe('invalid status: nope (use awaiting_confirm|complete)')

    const badAction = await rustCall('cmd::goal::control', { action: 'nope' })
    expect(badAction.isError).toBe(true)
    expect(parse(badAction)).toBe('invalid action: nope (use pause|resume|activate|clear)')

    const noPause = await rustCall('cmd::goal::control', { action: 'pause' })
    expect(noPause.isError).toBe(true)
    expect(parse(noPause)).toBe('no running goal to pause')

    const noopClear = await rustCall('cmd::goal::control', { action: 'clear' })
    expect(noopClear.isError).not.toBe(true)
    expect(parse(noopClear)).toEqual({ goal: null })

    const noResume = await rustCall('cmd::goal::control', { action: 'resume' })
    expect(noResume.isError).toBe(true)
    expect(parse(noResume)).toBe('no goal to resume')

    expect(parse(await rustCall('cmd::goal::get', {}))).toEqual({ goal: null })
    expect(readDiskGoal(rustRoot)).toBeNull()
  })

  it('seeds a goal on first update, runs full lifecycle, clears, and caps clarifiedObjective', async () => {
    rmSync(join(rustRoot, '.waw'), { recursive: true, force: true })

    const seededRes = await rustCall('cmd::goal::update', {
      status: 'awaiting_confirm',
      objective: '  ship it  ',
      clarifiedObjective: '  ship it with tests  ',
    })
    expect(seededRes.isError).not.toBe(true)
    const seeded = parse(seededRes) as { goal: Goal }
    expect(seeded.goal).toMatchObject({
      objective: 'ship it',
      clarifiedObjective: 'ship it with tests',
      status: 'awaiting_confirm',
      tokensUsed: 0,
      timeUsedSeconds: 0,
      iterationCount: 0,
    })
    expect(readDiskGoal(rustRoot)).toEqual(seeded.goal)

    const activatedRes = await rustCall('cmd::goal::control', { action: 'activate' })
    expect(activatedRes.isError).not.toBe(true)
    expect((parse(activatedRes) as { goal: Goal }).goal).toMatchObject({
      status: 'active',
      pursuitPhase: 'audit',
    })

    const reClarified = await rustCall('cmd::goal::update', {
      status: 'awaiting_confirm',
      clarifiedObjective: '  refined  ',
    })
    expect(reClarified.isError).not.toBe(true)
    expect((parse(reClarified) as { goal: Goal }).goal).toMatchObject({
      status: 'awaiting_confirm',
      clarifiedObjective: 'refined',
    })

    const paused = await rustCall('cmd::goal::control', { action: 'pause' })
    expect(paused.isError).not.toBe(true)
    expect((parse(paused) as { goal: Goal }).goal).toMatchObject({
      status: 'paused',
      pauseReason: 'user',
    })

    const resumed = await rustCall('cmd::goal::control', { action: 'resume' })
    expect(resumed.isError).not.toBe(true)
    const resumedGoal = (parse(resumed) as { goal: Goal }).goal
    expect(resumedGoal.status).toBe('active')
    expect(resumedGoal.pauseReason).toBeUndefined()

    const completed = await rustCall('cmd::goal::update', { status: 'complete' })
    expect(completed.isError).not.toBe(true)
    expect((parse(completed) as { goal: Goal }).goal.status).toBe('complete')

    const realClear = await rustCall('cmd::goal::control', { action: 'clear' })
    expect(realClear.isError).not.toBe(true)
    expect(parse(realClear)).toEqual({ goal: null, cleared: true })
    expect(readDiskGoal(rustRoot)?.status).toBe('cleared')

    const tooLong = await rustCall('cmd::goal::update', {
      status: 'awaiting_confirm',
      objective: 'x',
      clarifiedObjective: 'y'.repeat(4001),
    })
    expect(tooLong.isError).toBe(true)
    expect(parse(tooLong)).toBe('clarifiedObjective must be at most 4000 characters')
  })

  it('returns no goal for cleared files and reports remainingTokens', async () => {
    rmSync(join(rustRoot, '.waw'), { recursive: true, force: true })
    const goal: Goal = {
      objective: 'budgeted',
      status: 'active',
      startedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      tokensUsed: 30,
      timeUsedSeconds: 4,
      tokenBudget: 100,
      iterationCount: 2,
    }
    mkdirSync(join(rustRoot, '.waw', 'goals'), { recursive: true })
    await writeGoal(rustRoot, structuredClone(goal), 's1')

    const active = await rustCall('cmd::goal::get', {})
    expect(active.isError).not.toBe(true)
    expect(parse(active)).toMatchObject({
      goal: expect.objectContaining({ ...goal, updatedAt: expect.any(String) }),
      remainingTokens: 70,
    })

    await writeGoal(rustRoot, { ...goal, status: 'cleared' }, 's1')
    expect(parse(await rustCall('cmd::goal::get', {}))).toEqual({ goal: null })
  })

  it('quarantines an unreadable goal file and reports no goal', async () => {
    rmSync(join(rustRoot, '.waw'), { recursive: true, force: true })
    mkdirSync(join(rustRoot, '.waw', 'goals'), { recursive: true })
    writeFileSync(join(rustRoot, '.waw', 'goals', 's1.json'), '{ broken')

    const res = await rustCall('cmd::goal::get', {})
    expect(res.isError).not.toBe(true)
    expect(parse(res)).toEqual({ goal: null })
    const names = readdirSync(join(rustRoot, '.waw', 'goals'))
    expect(names.some((name) => name.startsWith('s1.json.corrupt-'))).toBe(true)
  })

  it('serializes concurrent multi-process Rust goal mutations cleanly', async () => {
    const sharedRoot = join(root, 'shared-concurrent')
    mkdirSync(sharedRoot, { recursive: true })
    const secondClient = new WawTools(binary!)
    try {
      const seed = await rustCall(
        'cmd::goal::update',
        {
          status: 'awaiting_confirm',
          objective: 'concurrent goal',
          clarifiedObjective: 'concurrent goal',
        },
        sharedRoot,
      )
      expect(seed.isError).not.toBe(true)
      const activate = await rustCall('cmd::goal::control', { action: 'activate' }, sharedRoot)
      expect(activate.isError).not.toBe(true)

      const ops: Array<Promise<CallToolResult>> = []
      for (let i = 0; i < 6; i += 1) {
        ops.push(
          client!.call(
            'cmd::goal::control',
            { action: i % 2 === 0 ? 'pause' : 'resume', __sessionId: 's1' },
            { workspaceRoot: sharedRoot, timeoutMs: 60_000 },
          ),
          secondClient.call(
            'cmd::goal::update',
            {
              status: 'awaiting_confirm',
              clarifiedObjective: `rust2-${i}`,
              __sessionId: 's1',
            },
            { workspaceRoot: sharedRoot, timeoutMs: 60_000 },
          ),
          client!.call(
            'cmd::goal::control',
            { action: i % 2 === 0 ? 'resume' : 'pause', __sessionId: 's1' },
            { workspaceRoot: sharedRoot, timeoutMs: 60_000 },
          ),
          secondClient.call(
            'cmd::goal::update',
            {
              status: 'awaiting_confirm',
              clarifiedObjective: `rust1-${i}`,
              __sessionId: 's1',
            },
            { workspaceRoot: sharedRoot, timeoutMs: 60_000 },
          ),
        )
      }
      await Promise.all(ops)

      const parsed = readDiskGoal(sharedRoot)
      expect(parsed).not.toBeNull()
      expect(['active', 'paused', 'awaiting_confirm']).toContain(parsed!.status)
      expect(parsed!.objective).toBe('concurrent goal')

      const names = readdirSync(join(sharedRoot, '.waw', 'goals'))
      expect(names.filter((name) => name.endsWith('.tmp'))).toEqual([])
      expect(names.filter((name) => name.endsWith('.lock'))).toEqual([])
      expect(names.filter((name) => name.includes('.evict.'))).toEqual([])
    } finally {
      secondClient.close()
    }
  })
})
