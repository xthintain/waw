/**
 * The bundled-plugin runner, and the one mechanism that uses it.
 *
 * Two levels on purpose. The first exercises the runner in isolation — what it
 * keeps, what it takes back, and what one broken mechanism costs the others. The
 * second goes through `createComposition`, because the property that matters is
 * end-to-end: the scheduler's tool is offered by the SAME gate that hides a
 * switched-off module, not by a second rule in this file.
 */
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { AppConfig } from '../config/index.js'
import { Scheduler } from '../agent/scheduler.js'
import { ToolRegistry } from '../agent/tool-registry.js'
import { ModuleRegistry } from '../core/registry.js'
import { PluginModuleBridge } from '../plugin/module-bridge.js'
import type { BundledNested, BundledPlugin } from '../plugin/bundled.js'
import type { PluginHub } from '../plugin-hub/hub.js'
import type { CallToolResult } from '../agent/types.js'
import { createComposition } from '../agent/composition.js'
import { WawTools, resolveWawToolsBinary } from '../host/native-tools/waw-tools.js'
import { runBundledPlugins } from './runner.js'
import { writeGoal, type Goal } from './goal/store.js'
import { writePlan, type Plan } from './plan/store.js'
import { PLAN_TOOL_NAMES } from './plan/tools.js'

const binary = resolveWawToolsBinary()
let nativeTools: WawTools | undefined

beforeAll(() => {
  if (binary) nativeTools = new WawTools(binary)
})

afterAll(async () => {
  await nativeTools?.close()
})

/** The hub is only READ here (one status list); nothing is started in these tests. */
const HUB = {} as unknown as PluginHub

/** None of the mechanisms under test dispatches a child run. */
const NO_NESTED: BundledNested = async () => ({ ok: false, error: 'no kernel in this test' })

/** Nothing in these fixtures reads or writes the program's directories. */
const PATHS = {
  workspaceRoot: '/tmp/waw-w',
  configDir: '/tmp/waw-c',
  skillsDir: '/tmp/waw-c/skills',
}

/** The standalone runner has no sidebar; the composition tests pass the real sink. */
const NO_SESSION = { setTitle: () => {} }

function registryAndBridge(): {
  registry: ToolRegistry
  modules: ModuleRegistry
  bridge: PluginModuleBridge
} {
  const modules = new ModuleRegistry()
  const registry = new ToolRegistry()
  const bridge = new PluginModuleBridge({ registry: modules, chains: () => ({}) })
  return { registry, modules, bridge }
}

function echoPlugin(name: string, tool: string): BundledPlugin {
  return {
    name,
    factory(api, host) {
      api.modules.declare({ id: name, summary: `${name} demo`, owns: { tools: [tool] } })
      api.prompt.section(name, `${name} instructions`)
      host.tools.register(
        { name: tool, description: 'demo', inputSchema: { type: 'object' } },
        async (): Promise<CallToolResult> => ({ content: [{ type: 'text', text: 'ok' }] }),
      )
    },
  }
}

describe('runBundledPlugins', () => {
  it('makes a mechanism a module the rest of the program can see and gate', () => {
    const { registry, modules, bridge } = registryAndBridge()
    const prompts = new Map<string, string>()
    const runtime = runBundledPlugins({
      plugins: [echoPlugin('demo', 'demo::echo')],
      registry,
      moduleBridge: bridge,
      promptSections: prompts,
      llm: () => ({ model: 'm' }),
      hub: HUB,
      paths: PATHS,
      session: NO_SESSION,
      mode: 'cli',
      nested: NO_NESTED,
    })

    expect(runtime.results).toEqual([{ name: 'demo', state: 'loaded' }])
    expect(modules.has('demo')).toBe(true)
    expect(modules.ownerOfTool('demo::echo')).toBe('demo')
    // The prompt section reaches the same live map the composition merges.
    expect(prompts.get('demo')).toBe('demo instructions')
    expect(registry.get('demo::echo')).toBeDefined()

    // The gate is one rule over the registry: off means the owner says no.
    modules.setEnabled('demo', false)
    expect(modules.isEnabled(modules.ownerOfTool('demo::echo') ?? '')).toBe(false)
  })

  it('costs a broken mechanism only itself', () => {
    const { registry, modules, bridge } = registryAndBridge()
    const broken: BundledPlugin = {
      name: 'broken',
      factory(api, host) {
        api.modules.declare({ id: 'broken', summary: 'broken', owns: { tools: ['broken::tool'] } })
        host.tools.register(
          { name: 'broken::tool', description: 'x', inputSchema: { type: 'object' } },
          async () => ({ content: [{ type: 'text', text: 'x' }] }),
        )
        throw new Error('bad install')
      },
    }
    const runtime = runBundledPlugins({
      plugins: [broken, echoPlugin('demo', 'demo::echo')],
      registry,
      moduleBridge: bridge,
      promptSections: new Map(),
      llm: () => null,
      hub: HUB,
      paths: PATHS,
      session: NO_SESSION,
      mode: 'cli',
      nested: NO_NESTED,
    })

    expect(runtime.results).toEqual([
      { name: 'broken', state: 'failed', reason: 'bad install' },
      { name: 'demo', state: 'loaded' },
    ])
    // Half-installed is worse than absent: nothing it added survives.
    expect(registry.get('broken::tool')).toBeUndefined()
    expect(modules.has('broken')).toBe(false)
    expect(registry.get('demo::echo')).toBeDefined()
  })

  it('takes everything back when disposed, including a module’s own dispose', () => {
    const { registry, modules, bridge } = registryAndBridge()
    let disposed = 0
    const plugin: BundledPlugin = {
      name: 'demo',
      factory(api, host) {
        api.modules.declare({
          id: 'demo',
          summary: 'demo',
          owns: { tools: ['demo::echo'] },
          dispose: () => {
            disposed += 1
          },
        })
        host.tools.register(
          { name: 'demo::echo', description: 'x', inputSchema: { type: 'object' } },
          async () => ({ content: [{ type: 'text', text: 'x' }] }),
        )
      },
    }
    const runtime = runBundledPlugins({
      plugins: [plugin],
      registry,
      moduleBridge: bridge,
      promptSections: new Map(),
      llm: () => null,
      hub: HUB,
      paths: PATHS,
      session: NO_SESSION,
      mode: 'cli',
      nested: NO_NESTED,
    })

    runtime.dispose()
    expect(disposed).toBe(1)
    expect(registry.get('demo::echo')).toBeUndefined()
    expect(modules.has('demo')).toBe(false)
    // Idempotent: a host that disposes twice must not un-register twice.
    runtime.dispose()
  })
})

async function compositionAt(dir: string): Promise<ReturnType<typeof createComposition>> {
  const cfg: AppConfig = {
    workspaceRoot: dir,
    configDir: join(dir, '.waw'),
    skillsDir: join(dir, '.waw', 'skills'),
    llm: {
      apiKey: undefined,
      baseUrl: undefined,
      model: 'gpt-4o-mini',
      wireFormat: 'openai_chat',
      temperature: 0.7,
      reasoningEffort: 'off',
      contextTokens: 128_000,
    },
    shellPolicy: { whitelist: [], blacklist: [] },
    toolBlacklist: [],
    tasks: { foregroundMs: 120_000, maxMs: 1_800_000 },
    plugins: {
      storePath: join(dir, 'plugins.json'),
      autoLoad: [],
      servers: [],
      disabledPlugins: [],
    },
  }
  return createComposition(cfg, { mode: 'desktop', ...(nativeTools ? { nativeTools } : {}) })
}

/** A throwaway workspace, for a test that needs to look at what a mechanism wrote. */
function composition(): Promise<ReturnType<typeof createComposition>> {
  return mkdtemp(join(tmpdir(), 'waw-bundled-')).then((dir) => compositionAt(dir))
}

describe('the scheduler as a bundled plugin', () => {
  it('registers a module whose api is the live scheduler', async () => {
    const c = await composition()
    expect(c.modules.list().map((m) => m.id)).toContain('scheduler')
    expect(c.modules.get('scheduler')).toBeInstanceOf(Scheduler)
    expect(c.registry.get('cmd::scheduler')).toBeDefined()
    c.bundled.dispose()
  })

  it('hides its tool when the module is switched off, and offers it again when on', async () => {
    const c = await composition()
    const names = (): string[] => c.toolsOpenAi().map((t) => t.function.name)
    // On-demand: registered, but not offered until this conversation loads it.
    expect(c.registry.get('cmd::scheduler')).toBeDefined()
    expect(names()).not.toContain('cmd::scheduler')
    c.surface.advertise(['cmd::scheduler'])
    expect(names()).toContain('cmd::scheduler')

    expect(c.modules.setEnabled('scheduler', false)).toEqual({ ok: true })
    expect(names()).not.toContain('cmd::scheduler')
    // Hidden from the model, still present in the catalogue: the switch decides
    // whether it is OFFERED, not whether the code exists.
    expect(c.registry.get('cmd::scheduler')).toBeDefined()

    expect(c.modules.setEnabled('scheduler', true)).toEqual({ ok: true })
    expect(names()).toContain('cmd::scheduler')
    c.bundled.dispose()
  })

  it('removes the tool with the mechanism when unloaded', async () => {
    const c = await composition()
    c.bundled.dispose()
    expect(c.registry.get('cmd::scheduler')).toBeUndefined()
    expect(c.modules.has('scheduler')).toBe(false)
  })
})

describe('the subagent as a bundled plugin', () => {
  it('owns the tool through a module the rest of the program can see', async () => {
    const c = await composition()
    // Owning it is what makes the switch bite; an unowned tool is offered by
    // design, so a mechanism that registered without claiming would look fine
    // and never hide.
    expect(c.modules.ownerOfTool('cmd::subagent')).toBe('subagent')
    expect(c.registry.get('cmd::subagent')).toBeDefined()
    c.bundled.dispose()
  })

  it('stops offering the tool when switched off', async () => {
    const c = await composition()
    expect(c.modules.setEnabled('subagent', false)).toEqual({ ok: true })
    expect(c.toolsOpenAi().map((t) => t.function.name)).not.toContain('cmd::subagent')
    expect(c.modules.setEnabled('subagent', true)).toEqual({ ok: true })
    expect(c.toolsOpenAi().map((t) => t.function.name)).toContain('cmd::subagent')
    c.bundled.dispose()
  })

  it('is what the model calls for a real dispatch', async () => {
    // The plugin does not reimplement the child run: it asks the host, and this
    // goes through the same executor the model would. A stub turn is enough to
    // prove the wiring; the isolation rules have their own tests.
    const c = await composition()
    const res = await c.executor.call(
      'cmd::subagent',
      { task: { prompt: 'hello' } },
      {
        requestId: 't',
        signal: new AbortController().signal,
        workspaceRoot: process.cwd(),
        sessionId: 's1',
      },
    )
    const text = res.content[0]?.type === 'text' ? res.content[0].text : ''
    const parsed = JSON.parse(text) as { results?: Array<{ ok: boolean; text?: string }> }
    expect(parsed.results?.[0]?.ok).toBe(true)
    c.bundled.dispose()
  })
})

describe('the memory as a bundled plugin', () => {
  it('owns the whole mem:: family', async () => {
    const c = await composition()
    expect(c.modules.ownerOfTool('mem::create_entities')).toBe('memory')
    expect(c.modules.ownerOfTool('mem::read_graph')).toBe('memory')
    c.bundled.dispose()
  })

  it('hides every mem tool when switched off', async () => {
    const c = await composition()
    const names = (): string[] => c.toolsOpenAi().map((t) => t.function.name)
    // Memory rides the on-demand pack: admit it first, then prove the switch
    // still hides the WHOLE family once it is in tools[].
    c.surface.advertise(
      c.registry
        .list()
        .filter((d) => d.name.startsWith('mem::'))
        .map((d) => d.name),
    )
    expect(names().some((n) => n.startsWith('mem::'))).toBe(true)
    expect(c.modules.setEnabled('memory', false)).toEqual({ ok: true })
    // The whole family goes: a module that owns nine tools and hides seven would
    // be a switch that half works.
    expect(names().some((n) => n.startsWith('mem::'))).toBe(false)
    c.bundled.dispose()
  })

  it.skipIf(!binary)('writes the graph where the program says, and reads it back', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'waw-memory-'))
    const c = await compositionAt(dir)
    const ctx = {
      requestId: 't',
      signal: new AbortController().signal,
      workspaceRoot: dir,
      sessionId: 's1',
    }
    c.surface.advertise(['mem::create_entities', 'mem::read_graph'])
    await c.executor.call(
      'mem::create_entities',
      { entities: [{ name: 'alpha', entityType: 'thing', observations: ['one'] }] },
      ctx,
    )
    const res = await c.executor.call('mem::read_graph', {}, ctx)
    const text = res.content[0]?.type === 'text' ? res.content[0].text : ''
    expect(text).toContain('alpha')
    // Beside the program's config, not the workspace: that is the location the
    // web runtime and every earlier TUI release used.
    const raw = await readFile(join(dir, '.waw', 'memory.jsonl'), 'utf8')
    expect(raw).toContain('"alpha"')
    c.bundled.dispose()
  })
})

describe('plan and goal as bundled plugins', () => {
  it('are two modules, so one can be off while the other stays on', async () => {
    const c = await composition()
    expect(c.modules.ownerOfTool('cmd::plan::create')).toBe('plan')
    expect(c.modules.ownerOfTool('cmd::goal::update')).toBe('goal')
    const names = (): string[] => c.toolsOpenAi().map((t) => t.function.name)
    expect(c.modules.setEnabled('plan', false)).toEqual({ ok: true })
    expect(names().some((n) => n.startsWith('cmd::plan::'))).toBe(false)
    // The goal loop does not depend on plan mode; the split is the point.
    expect(names()).toContain('cmd::goal::get')
    c.bundled.dispose()
  })

  it.skipIf(!binary)('keeps plans per session on disk, where the Plan UI reads them', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'waw-plan-'))
    const c = await compositionAt(dir)
    const ctx = (sessionId: string) => ({
      requestId: 't',
      signal: new AbortController().signal,
      workspaceRoot: dir,
      sessionId,
    })
    await c.executor.call('cmd::plan::create', { objective: '修一个 bug' }, ctx('s1'))
    const mine = await c.executor.call('cmd::plan::get', {}, ctx('s1'))
    const other = await c.executor.call('cmd::plan::get', {}, ctx('s2'))
    const planText = mine.content[0]?.type === 'text' ? mine.content[0].text : ''
    const otherText = other.content[0]?.type === 'text' ? other.content[0].text : ''
    expect(JSON.parse(planText)).toMatchObject({ plan: { kind: 'problem' } })
    // A second session must not inherit another session's TODO list.
    expect(JSON.parse(otherText)).toEqual({ plan: null })
    const raw = await readFile(join(dir, '.waw', 'plans', 's1.json'), 'utf8')
    expect(JSON.parse(raw)).toMatchObject({ sessionId: 's1', kind: 'problem' })
    c.bundled.dispose()
  })
})

describe('what a mechanism declares is what it installs', () => {
  it('plan owns the tools and the pipelines it actually inserts into', async () => {
    const c = await composition()
    const meta = c.modules.meta('plan')
    expect(meta?.owns?.tools).toEqual([...PLAN_TOOL_NAMES])
    // `toolCall` carries the nudge; `turnStart` carries the plan snapshot and the
    // end reminder. A declaration naming a pipeline that does not exist (or
    // omitting one it uses) made the switch a guess.
    expect(meta?.owns?.pipelines).toEqual(['toolCall', 'turnStart'])
    expect(c.pipelines.toolCall.ids()).toContain('plan')
    expect(c.pipelines.turnStart.ids()).toContain('plan')
    for (const name of PLAN_TOOL_NAMES) expect(c.modules.ownerOfTool(name)).toBe('plan')
    c.bundled.dispose()
  })

  it('takes plan’s tools, nudge stage and module back on unload', async () => {
    const c = await composition()
    c.bundled.dispose()
    expect(c.pipelines.toolCall.ids()).not.toContain('plan')
    for (const name of PLAN_TOOL_NAMES) expect(c.registry.get(name)).toBeUndefined()
    expect(c.modules.has('plan')).toBe(false)
  })

  it('takes spec’s tools, prompt section and module back on unload', async () => {
    const c = await composition()
    expect(c.pluginPromptSections.get('spec')).toBeTruthy()
    expect(c.modules.get('spec')).toBeDefined()
    c.bundled.dispose()
    expect(c.pluginPromptSections.get('spec')).toBeUndefined()
    expect(c.registry.get('spec::specify')).toBeUndefined()
    expect(c.modules.has('spec')).toBe(false)
  })

  it('takes pursuit’s continuation stage back on unload', async () => {
    const c = await composition()
    expect(c.pipelines.continuation.ids()).toContain('pursuit')
    c.bundled.dispose()
    expect(c.pipelines.continuation.ids()).not.toContain('pursuit')
    expect(c.modules.has('pursuit')).toBe(false)
  })
})

describe('plan takes the spec rows only while spec is on', () => {
  const stepsOf = async (
    c: ReturnType<typeof createComposition>,
    dir: string,
  ): Promise<string[]> => {
    const res = await c.executor.call(
      'cmd::plan::create',
      { objective: '加一个接口', kind: 'feature' },
      { requestId: 't', signal: new AbortController().signal, workspaceRoot: dir, sessionId: 's1' },
    )
    const text = res.content[0]?.type === 'text' ? res.content[0].text : ''
    const body = JSON.parse(text) as { plan: { currentTodo: { scaffoldStep: string } } }
    return [body.plan.currentTodo.scaffoldStep]
  }

  it.skipIf(!binary)('starts on the spec workflow while the module is on', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'waw-plan-spec-'))
    const c = await compositionAt(dir)
    expect(await stepsOf(c, dir)).toEqual(['specify'])
    c.bundled.dispose()
  })

  it.skipIf(!binary)(
    'falls back to the plain template when the module is switched off',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'waw-plan-spec-'))
      const c = await compositionAt(dir)
      expect(c.modules.setEnabled('spec', false)).toEqual({ ok: true })
      expect(await stepsOf(c, dir)).toEqual(['clarify-scope'])
      c.bundled.dispose()
    },
  )
})

describe('the title as a bundled plugin', () => {
  it('renames the run’s own conversation, not whichever is on screen', async () => {
    const c = await composition()
    expect(c.modules.ownerOfTool('session::set_title')).toBe('title')
    const renamed: string[] = []
    // Bound per call, as the runner binds it per run: two conversations in flight
    // must not rename each other.
    const ctx = (sink: (t: string) => void) => ({
      requestId: 't',
      signal: new AbortController().signal,
      workspaceRoot: process.cwd(),
      sessionId: 's1',
      onSessionTitle: sink,
    })
    const res = await c.executor.call(
      'session::set_title',
      { title: '排查模型切换' },
      ctx((t) => renamed.push(t)),
    )
    expect(res.isError).toBeFalsy()
    expect(renamed).toEqual(['排查模型切换'])
    // The placeholder is refused: renaming to it would look like nothing happened.
    const bad = await c.executor.call(
      'session::set_title',
      { title: '新会话' },
      ctx((t) => renamed.push(t)),
    )
    expect(bad.isError).toBe(true)
    expect(renamed).toHaveLength(1)
    c.bundled.dispose()
  })

  it('stops offering the rename when switched off', async () => {
    const c = await composition()
    expect(c.modules.setEnabled('title', false)).toEqual({ ok: true })
    expect(c.toolsOpenAi().map((t) => t.function.name)).not.toContain('session::set_title')
    c.bundled.dispose()
  })
})

describe('pursuit as a bundled plugin', () => {
  const NOW = '2026-10-27T00:00:00.000Z'
  const activeGoal = (): Goal => ({
    objective: '把 TUI 对齐到 web',
    status: 'active',
    startedAt: NOW,
    updatedAt: NOW,
    tokensUsed: 0,
    timeUsedSeconds: 0,
    iterationCount: 0,
  })
  const openPlan = (): Plan => ({
    id: 'p1',
    sessionId: 's1',
    kind: 'feature',
    title: '对齐',
    objective: '把 TUI 对齐到 web',
    status: 'active',
    todos: [
      {
        id: 't1',
        order: 1,
        title: '补齐 continuation 接缝',
        mustComplete: true,
        status: 'pending',
        scaffoldStep: 'seam',
        detailAnchor: 'continuation',
      },
    ],
    planDir: '.waw/plans/p1',
    createdAt: NOW,
    updatedAt: NOW,
  })

  it('owns the continuation pipeline', async () => {
    const c = await composition()
    expect(c.modules.ownerOfPipeline('continuation')).toBe('pursuit')
    c.bundled.dispose()
  })

  it('keeps an active goal moving and records the round on disk', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'waw-pursuit-'))
    const c = await compositionAt(dir)
    await writeGoal(dir, activeGoal(), 's1')

    const first = await c.pipelines.continuation.run({
      round: 1,
      toolCalls: 0,
      queued: false,
      sessionId: 's1',
    })
    expect(first.continue).toBe(true)
    expect(first.inject).toContain('自我审查')
    const stored = JSON.parse(await readFile(join(dir, '.waw', 'goals', 's1.json'), 'utf8'))
    expect(stored).toMatchObject({ iterationCount: 1, pursuitPhase: 'audit' })

    // The next round alternates to the continue nudge, not a second audit.
    const second = await c.pipelines.continuation.run({
      round: 2,
      toolCalls: 0,
      queued: false,
      sessionId: 's1',
    })
    expect(second.inject).toContain('停止轮询用户')
    c.bundled.dispose()
  })

  it('drives the plan one current todo at a time', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'waw-pursuit-'))
    const c = await compositionAt(dir)
    await writePlan(dir, openPlan())

    const out = await c.pipelines.continuation.run({
      round: 1,
      toolCalls: 0,
      queued: false,
      sessionId: 's1',
    })
    expect(out.continue).toBe(true)
    expect(out.inject).toContain('补齐 continuation 接缝')
    // A different conversation has no plan of its own.
    const other = await c.pipelines.continuation.run({
      round: 1,
      toolCalls: 0,
      queued: false,
      sessionId: 's2',
    })
    expect(other).toEqual({ continue: false })
    c.bundled.dispose()
  })

  it('falls back to the ordinary stop rule when switched off', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'waw-pursuit-'))
    const c = await compositionAt(dir)
    await writeGoal(dir, activeGoal(), 's1')
    expect(c.modules.setEnabled('pursuit', false)).toEqual({ ok: true })

    const out = await c.pipelines.continuation.run({
      round: 1,
      toolCalls: 0,
      queued: false,
      sessionId: 's1',
    })
    expect(out).toEqual({ continue: false })
    const stored = JSON.parse(await readFile(join(dir, '.waw', 'goals', 's1.json'), 'utf8'))
    expect(stored.iterationCount).toBe(0)
    c.bundled.dispose()
  })

  it('lets an interjection still continue a run with no pursuit state', async () => {
    const c = await composition()
    const out = await c.pipelines.continuation.run({
      round: 1,
      toolCalls: 0,
      queued: true,
      sessionId: 'nobody',
    })
    expect(out).toEqual({ continue: true })
    c.bundled.dispose()
  })
})

describe('observability as a bundled plugin', () => {
  async function eventually<T>(read: () => Promise<T>): Promise<T> {
    let last: unknown
    for (let i = 0; i < 100; i += 1) {
      try {
        return await read()
      } catch (err) {
        last = err
        await new Promise((r) => setTimeout(r, 10))
      }
    }
    throw last
  }

  it('appends run_start, every turn (terminal one included) and run_end', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'waw-obs-'))
    const c = await compositionAt(dir)
    expect(c.modules.ownerOfPipeline('turnEnd')).toBe('observability')
    expect(c.modules.ownerOfPipeline('runEnd')).toBe('observability')

    c.pipelines.turnStart.run({ round: 1, messages: [], sessionId: 's1' })
    c.pipelines.turnEnd.run({
      round: 1,
      messages: [],
      text: 'hello',
      toolCalls: 2,
      sessionId: 's1',
      reason: 'tool_calls',
      continuation: 'continue',
      usage: { promptTokens: 100, completionTokens: 8 },
      finish: { end: 'message_stop', stopReason: 'tool_use' },
    })
    c.pipelines.turnStart.run({ round: 2, messages: [], sessionId: 's1' })
    c.pipelines.turnEnd.run({
      round: 2,
      messages: [],
      text: 'SQL 返回空',
      toolCalls: 0,
      sessionId: 's1',
      reason: 'no_tool_calls',
      continuation: 'stop',
      finish: { end: 'message_stop', stopReason: 'end_turn' },
    })
    c.pipelines.runEnd.run({
      sessionId: 's1',
      rounds: 2,
      toolCalls: 2,
      durationMs: 1200,
      outcome: 'done',
      reason: 'no_tool_calls',
    })

    const lines = await eventually(async () => {
      const raw = await readFile(join(dir, '.waw', 'runs', 's1.jsonl'), 'utf8')
      const parsed = raw
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as Record<string, unknown>)
      if (parsed.length < 4) throw new Error(`only ${parsed.length} lines`)
      return parsed
    })
    expect(lines.map((l) => l['type'])).toEqual(['run_start', 'turn', 'turn', 'run_end'])
    expect(lines[1]).toMatchObject({
      round: 1,
      toolCalls: 2,
      textChars: 5,
      reason: 'tool_calls',
      continuation: 'continue',
      usage: { promptTokens: 100, completionTokens: 8 },
      finish: { end: 'message_stop', stopReason: 'tool_use' },
    })
    expect(typeof lines[1]!['durationMs']).toBe('number')
    // The terminal round is the one that used to vanish from the ledger.
    expect(lines[2]).toMatchObject({ round: 2, toolCalls: 0, reason: 'no_tool_calls' })
    expect(lines[3]).toMatchObject({ outcome: 'done', reason: 'no_tool_calls', rounds: 2 })
    // A second conversation gets its own ledger, not this one.
    const other = join(dir, '.waw', 'runs', 's2.jsonl')
    await expect(readFile(other, 'utf8')).rejects.toThrow()
    c.bundled.dispose()
  })

  it('writes nothing when switched off', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'waw-obs-'))
    const c = await compositionAt(dir)
    expect(c.modules.setEnabled('observability', false)).toEqual({ ok: true })
    c.pipelines.turnStart.run({ round: 1, messages: [], sessionId: 's1' })
    c.pipelines.turnEnd.run({ round: 1, messages: [], text: 'hi', toolCalls: 0, sessionId: 's1' })
    await new Promise((r) => setTimeout(r, 50))
    await expect(readFile(join(dir, '.waw', 'runs', 's1.jsonl'), 'utf8')).rejects.toThrow()
    c.bundled.dispose()
  })
})
