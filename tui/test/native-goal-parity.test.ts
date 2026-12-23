// Cross-language parity for `cmd::goal::*`. The TS handlers are registered
// against their own workspace and the sidecar against another; results and the
// resulting `.waw/goals/<session>.json` files are compared after normalizing
// the two timestamps the handlers generate at call time.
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
import type { CallToolResult, ToolContext, ToolHandler } from '../src/agent/types.js'
import { WawTools, resolveWawToolsBinary } from '../src/host/native-tools/waw-tools.js'
import type { Goal } from '../src/plugins/goal/store.js'
import { goalTools } from '../src/plugins/goal/tools.js'

const binary = resolveWawToolsBinary()
const root = mkdtempSync(join(tmpdir(), 'waw-goal-'))
const tsRoot = join(root, 'ts')
const rustRoot = join(root, 'rust')
let client: WawTools | null = null
const handlers = new Map<string, ToolHandler>()

const ctx: ToolContext = {
  requestId: 'goal-parity',
  signal: new AbortController().signal,
  workspaceRoot: tsRoot,
  sessionId: 's1',
}

function normalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalize)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, child]) => [
        key,
        key === 'startedAt' || key === 'updatedAt' ? '<ts>' : normalize(child),
      ]),
    )
  }
  return value
}

function parse(result: CallToolResult): unknown {
  const text = result.content.find((block) => block.type === 'text')?.text
  if (!text) return null
  if (result.isError === true) return text
  return JSON.parse(text) as unknown
}

function file(rootDir: string): string | null {
  const path = join(rootDir, '.waw', 'goals', 's1.json')
  if (!existsSync(path)) return null
  const raw = readFileSync(path, 'utf8')
  return raw.replace(/"(startedAt|updatedAt)": "[^"]+"/g, '"$1": "<ts>"')
}

function resultText(result: CallToolResult): string {
  const text = result.content.find((block) => block.type === 'text')?.text ?? ''
  return text.replace(/"?(startedAt|updatedAt)"?: ?"[^"]+"/g, '"$1":"<ts>"')
}

async function tsCall(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  const handler = handlers.get(name)
  if (!handler) throw new Error(`missing TS handler ${name}`)
  return handler(args, ctx)
}

async function rustCall(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  if (!client) throw new Error('waw-tools binary not built')
  return client.call(
    name,
    { ...args, __sessionId: 's1' },
    { workspaceRoot: rustRoot, timeoutMs: 60_000 },
  )
}

async function step(
  name: string,
  args: Record<string, unknown>,
): Promise<{ ts: unknown; rust: unknown }> {
  const ts = await tsCall(name, args)
  const rust = await rustCall(name, args)
  expect(normalize(parse(rust)), `${name} result`).toEqual(normalize(parse(ts)))
  expect(resultText(rust), `${name} result text`).toBe(resultText(ts))
  expect(rust.isError, `${name} isError`).toBe(ts.isError)
  expect(file(rustRoot), `${name} file`).toEqual(file(tsRoot))
  return { ts: parse(ts), rust: parse(rust) }
}

beforeAll(() => {
  mkdirSync(tsRoot, { recursive: true })
  mkdirSync(rustRoot, { recursive: true })
  for (const [definition, handler] of goalTools(tsRoot)) {
    handlers.set(definition.name, handler)
  }
  client = binary ? new WawTools(binary) : null
})

afterAll(() => {
  client?.close()
  rmSync(root, { recursive: true, force: true })
})

describe.skipIf(!binary)('cmd::goal::* parity', () => {
  it('matches the full clarify → confirm → active → complete lifecycle', async () => {
    await step('cmd::goal::get', {})
    await step('cmd::goal::update', { status: 'awaiting_confirm' })
    await step('cmd::goal::control', { action: 'activate' })
    await step('cmd::goal::update', { status: 'complete' })
    await step('cmd::goal::get', {})
    await step('cmd::goal::update', { status: 'complete' })
    await step('cmd::goal::update', { status: 'nope' })
    await step('cmd::goal::control', { action: 'nope' })
    await step('cmd::goal::control', { action: 'pause' })
    const noopClear = await step('cmd::goal::control', { action: 'clear' })
    expect(noopClear.ts).toEqual({ goal: null })
    expect(noopClear.rust).toEqual({ goal: null })
    await step('cmd::goal::get', {})
    await step('cmd::goal::control', { action: 'resume' })
    await step('cmd::goal::control', { action: 'activate' })
    await step('cmd::goal::get', {})
  })

  it('seeds a goal on first update and caps the clarified objective', async () => {
    rmSync(join(tsRoot, '.waw'), { recursive: true, force: true })
    rmSync(join(rustRoot, '.waw'), { recursive: true, force: true })
    // The handlers capture their roots; only fresh files are needed here.
    const seeded = await step('cmd::goal::update', {
      status: 'awaiting_confirm',
      objective: '  ship it  ',
      clarifiedObjective: '  ship it with tests  ',
    })
    expect((seeded.ts as { goal: { objective: string } }).goal.objective).toBe('ship it')
    await step('cmd::goal::control', { action: 'activate' })
    await step('cmd::goal::update', {
      status: 'awaiting_confirm',
      clarifiedObjective: '  refined  ',
    })
    await step('cmd::goal::control', { action: 'pause' })
    await step('cmd::goal::control', { action: 'resume' })
    await step('cmd::goal::update', { status: 'complete' })
    const realClear = await step('cmd::goal::control', { action: 'clear' })
    expect(realClear.ts).toEqual({ goal: null, cleared: true })
    expect(realClear.rust).toEqual({ goal: null, cleared: true })
    await step('cmd::goal::update', {
      status: 'awaiting_confirm',
      objective: 'x',
      clarifiedObjective: 'y'.repeat(4001),
    })
  })

  it('returns no goal for cleared files and reports remaining tokens', async () => {
    rmSync(join(tsRoot, '.waw'), { recursive: true, force: true })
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
    for (const dir of [tsRoot, rustRoot]) {
      mkdirSync(join(dir, '.waw', 'goals'), { recursive: true })
      // Use the handler's own writer so both sides start from their schema.
      const write = await import('../src/plugins/goal/store.js')
      await write.writeGoal(dir, structuredClone(goal), 's1')
    }
    const { ts } = await step('cmd::goal::get', {})
    expect(ts).toMatchObject({
      goal: expect.objectContaining({ ...goal, updatedAt: expect.any(String) }),
      remainingTokens: 70,
    })

    for (const dir of [tsRoot, rustRoot]) {
      const write = await import('../src/plugins/goal/store.js')
      await write.writeGoal(dir, { ...goal, status: 'cleared' }, 's1')
    }
    await step('cmd::goal::get', {})
  })

  it('quarantines an unreadable goal file and reports no goal', async () => {
    for (const dir of [tsRoot, rustRoot]) {
      rmSync(join(dir, '.waw'), { recursive: true, force: true })
      mkdirSync(join(dir, '.waw', 'goals'), { recursive: true })
      writeFileSync(join(dir, '.waw', 'goals', 's1.json'), '{ broken')
    }
    const { ts } = await step('cmd::goal::get', {})
    expect(ts).toEqual({ goal: null })
    for (const dir of [tsRoot, rustRoot]) {
      const names = readdirSync(join(dir, '.waw', 'goals'))
      expect(names.some((name) => name.startsWith('s1.json.corrupt-'))).toBe(true)
    }
  })

  it('serializes concurrent TS and multi-process Rust goal mutations cleanly', async () => {
    const sharedRoot = join(root, 'shared-concurrent')
    mkdirSync(sharedRoot, { recursive: true })
    const sharedHandlers = new Map<string, ToolHandler>()
    for (const [definition, handler] of goalTools(sharedRoot)) {
      sharedHandlers.set(definition.name, handler)
    }
    const sharedCtx: ToolContext = {
      requestId: 'goal-concurrent',
      signal: new AbortController().signal,
      workspaceRoot: sharedRoot,
      sessionId: 's1',
    }

    const secondClient = new WawTools(binary!)
    try {
      const seed = await sharedHandlers.get('cmd::goal::update')!(
        {
          status: 'awaiting_confirm',
          objective: 'concurrent goal',
          clarifiedObjective: 'concurrent goal',
        },
        sharedCtx,
      )
      expect(seed.isError).not.toBe(true)
      const activate = await sharedHandlers.get('cmd::goal::control')!(
        { action: 'activate' },
        sharedCtx,
      )
      expect(activate.isError).not.toBe(true)

      const ops: Array<Promise<CallToolResult>> = []
      for (let i = 0; i < 6; i += 1) {
        ops.push(
          sharedHandlers.get('cmd::goal::control')!(
            { action: i % 2 === 0 ? 'pause' : 'resume' },
            sharedCtx,
          ),
          sharedHandlers.get('cmd::goal::update')!(
            { status: 'awaiting_confirm', clarifiedObjective: `ts-${i}` },
            sharedCtx,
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
              clarifiedObjective: `rust2-${i}`,
              __sessionId: 's1',
            },
            { workspaceRoot: sharedRoot, timeoutMs: 60_000 },
          ),
        )
      }
      await Promise.all(ops)

      const goalFile = join(sharedRoot, '.waw', 'goals', 's1.json')
      const parsed = JSON.parse(readFileSync(goalFile, 'utf8')) as Goal
      expect(['active', 'paused', 'awaiting_confirm']).toContain(parsed.status)
      expect(parsed.objective).toBe('concurrent goal')

      const names = readdirSync(join(sharedRoot, '.waw', 'goals'))
      expect(names.filter((name) => name.endsWith('.tmp'))).toEqual([])
      expect(names.filter((name) => name.endsWith('.lock'))).toEqual([])
      expect(names.filter((name) => name.includes('.evict.'))).toEqual([])
    } finally {
      secondClient.close()
    }
  })
})
