import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DesktopToolPorts } from '../../desktop-ports/types.js'
import { ToolRegistry } from '../../tool-registry.js'
import type { CallToolResult, ToolContext } from '../../types.js'
import { applyNativeToolRuntime } from './native-runtime.js'
import { emitNativeGoal, emitNativePlan } from './register.js'

const ctx: ToolContext = {
  requestId: 'test',
  signal: new AbortController().signal,
  workspaceRoot: '/host',
  sessionId: 's1',
}

function registryWith(name: string, handler: () => Promise<CallToolResult>): ToolRegistry {
  const registry = new ToolRegistry()
  registry.register(
    {
      name,
      description: `description for ${name}`,
      inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
      usage: `usage for ${name}`,
      source: 'builtin',
      scope: 'workspace',
      category: 'fs',
    },
    handler,
  )
  return registry
}

function text(text: string): CallToolResult {
  return { content: [{ type: 'text', text }], isError: false }
}

afterEach(() => {
  delete process.env.WAW_TOOL_RUNTIME
})

describe('native tool runtime bridge', () => {
  it('passes the host config dir to github::inspect without changing the schema', async () => {
    process.env.WAW_TOOL_RUNTIME = 'rust'
    const registry = registryWith('github::inspect', async () => text('ts'))
    const call = vi.fn(async () => text('rust'))
    applyNativeToolRuntime(
      registry,
      { available: () => true, unavailableReason: () => '', call },
      () => '/root',
      (name) => (name === 'github::inspect' ? { configDir: '/host/config' } : undefined),
    )
    const result = await registry.get('github::inspect')?.handler({ repo: 'a/b' }, ctx)
    expect(result?.content).toEqual([{ type: 'text', text: 'rust' }])
    expect(call).toHaveBeenCalledWith(
      'github::inspect',
      { repo: 'a/b', __configDir: '/host/config' },
      expect.objectContaining({ host: { configDir: '/host/config' } }),
    )
  })
  it('passes the host config dir to github::search without changing the schema', async () => {
    process.env.WAW_TOOL_RUNTIME = 'rust'
    const registry = registryWith('github::search', async () => text('ts'))
    const call = vi.fn(async () => text('rust'))
    applyNativeToolRuntime(
      registry,
      { available: () => true, unavailableReason: () => '', call },
      () => '/root',
      (name) => (name === 'github::search' ? { configDir: '/host/config' } : undefined),
    )
    const result = await registry.get('github::search')?.handler({ query: 'pdf' }, ctx)
    expect(result?.content).toEqual([{ type: 'text', text: 'rust' }])
    expect(call).toHaveBeenCalledWith(
      'github::search',
      { query: 'pdf', __configDir: '/host/config' },
      expect.objectContaining({ host: { configDir: '/host/config' } }),
    )
  })
  it('passes the host model catalogue to llm::list_models', async () => {
    process.env.WAW_TOOL_RUNTIME = 'rust'
    const registry = registryWith('llm::list_models', async () => text('ts'))
    const call = vi.fn(async () => text('rust'))
    const models = [
      { id: 'm1', modelId: 'up/model', provider: 'deepseek', active: true },
      { id: 'm2', modelId: 'up/model-2', provider: 'openai', active: false },
    ]
    applyNativeToolRuntime(
      registry,
      { available: () => true, unavailableReason: () => '', call },
      () => '/root',
      (name) => (name === 'llm::list_models' ? { models, activeModelId: 'up/model' } : undefined),
    )
    const result = await registry.get('llm::list_models')?.handler({}, ctx)
    expect(result?.content).toEqual([{ type: 'text', text: 'rust' }])
    expect(call).toHaveBeenCalledWith(
      'llm::list_models',
      { __models: models, __activeModelId: 'up/model' },
      expect.objectContaining({ host: { models, activeModelId: 'up/model' } }),
    )
  })
  it('passes the host config dir to mem::read_graph without changing the schema', async () => {
    process.env.WAW_TOOL_RUNTIME = 'rust'
    const registry = registryWith('mem::read_graph', async () => text('ts'))
    const call = vi.fn(async () => text('rust'))
    applyNativeToolRuntime(
      registry,
      { available: () => true, unavailableReason: () => '', call },
      () => '/root',
      (name) => (name.startsWith('mem::') ? { configDir: '/host/config' } : undefined),
    )
    const result = await registry.get('mem::read_graph')?.handler({}, ctx)
    expect(result?.content).toEqual([{ type: 'text', text: 'rust' }])
    expect(call).toHaveBeenCalledWith(
      'mem::read_graph',
      { __configDir: '/host/config' },
      expect.objectContaining({ host: { configDir: '/host/config' } }),
    )
  })
  it('passes the session and fixed workspace root to cmd::goal::*', async () => {
    process.env.WAW_TOOL_RUNTIME = 'rust'
    const registry = registryWith('cmd::goal::get', async () => text('ts'))
    const call = vi.fn(async () => text('rust'))
    applyNativeToolRuntime(
      registry,
      { available: () => true, unavailableReason: () => '', call },
      () => '/bound/project',
      (name) =>
        name.startsWith('cmd::goal::')
          ? { sessionId: 's1', workspaceRoot: '/host/workspace' }
          : undefined,
    )
    const result = await registry.get('cmd::goal::get')?.handler({}, ctx)
    expect(result?.content).toEqual([{ type: 'text', text: 'rust' }])
    expect(call).toHaveBeenCalledWith(
      'cmd::goal::get',
      { __sessionId: 's1' },
      expect.objectContaining({
        workspaceRoot: '/host/workspace',
        sessionId: 's1',
        host: { sessionId: 's1', workspaceRoot: '/host/workspace' },
      }),
    )
  })

  it('notifies the result observer only after a successful native call', async () => {
    process.env.WAW_TOOL_RUNTIME = 'rust'
    const registry = registryWith('cmd::goal::control', async () => text('ts'))
    const call = vi.fn(async () => text('rust'))
    const observe = vi.fn()
    applyNativeToolRuntime(
      registry,
      { available: () => true, unavailableReason: () => '', call },
      () => '/root',
      () => ({ sessionId: 's1' }),
      observe,
    )
    await registry.get('cmd::goal::control')?.handler({ action: 'pause' }, ctx)
    expect(observe).toHaveBeenCalledWith(
      'cmd::goal::control',
      { action: 'pause' },
      ctx,
      expect.objectContaining({ content: [{ type: 'text', text: 'rust' }] }),
    )
  })

  it('replays goal_updated after native updates and uses the cleared record for clear', () => {
    const root = mkdtempSync(join(tmpdir(), 'waw-goal-event-'))
    const emit = vi.fn()
    const ports = { workspaceRoot: root, emit } as unknown as DesktopToolPorts
    try {
      const update = emitNativeGoal(ports, 'cmd::goal::update', ctx, {
        content: [{ type: 'text', text: '{"goal":{"status":"awaiting_confirm"}}' }],
        isError: false,
      })
      expect(update).toBeUndefined()
      expect(emit).toHaveBeenLastCalledWith(
        {
          type: 'goal_updated',
          goal: { status: 'awaiting_confirm' },
          sessionId: 's1',
        },
        's1',
      )

      mkdirSync(join(root, '.waw', 'goals'), { recursive: true })
      writeFileSync(
        join(root, '.waw', 'goals', 's1.json'),
        '{"objective":"x","status":"cleared","startedAt":"t","updatedAt":"t","tokensUsed":0,"timeUsedSeconds":0,"iterationCount":0}\n',
      )
      emitNativeGoal(ports, 'cmd::goal::control', ctx, {
        content: [{ type: 'text', text: '{"goal":null,"cleared":true}' }],
        isError: false,
      })
      expect(emit).toHaveBeenLastCalledWith(
        {
          type: 'goal_updated',
          goal: expect.objectContaining({ objective: 'x', status: 'cleared' }),
          sessionId: 's1',
        },
        's1',
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('skips goal_updated on no-op clear without cleared:true', () => {
    const root = mkdtempSync(join(tmpdir(), 'waw-goal-noop-'))
    const emit = vi.fn()
    const ports = { workspaceRoot: root, emit } as unknown as DesktopToolPorts
    try {
      mkdirSync(join(root, '.waw', 'goals'), { recursive: true })
      writeFileSync(
        join(root, '.waw', 'goals', 's1.json'),
        '{"objective":"stale","status":"cleared","startedAt":"t","updatedAt":"t","tokensUsed":0,"timeUsedSeconds":0,"iterationCount":0}\n',
      )
      emitNativeGoal(ports, 'cmd::goal::control', ctx, {
        content: [{ type: 'text', text: '{"goal":null}' }],
        isError: false,
      })
      emitNativeGoal(ports, 'cmd::goal::control', ctx, {
        content: [{ type: 'text', text: '{"goal":null,"cleared":false}' }],
        isError: false,
      })
      expect(emit).not.toHaveBeenCalled()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('guards emitNativePlan against no-op clear and cleared plan races', async () => {
    const root = mkdtempSync(join(tmpdir(), 'waw-plan-event-'))
    const configDir = mkdtempSync(join(tmpdir(), 'waw-plan-cfg-'))
    const emit = vi.fn()
    const ports = { workspaceRoot: root, configDir, emit } as unknown as DesktopToolPorts
    const snapshotPath = join(configDir, 'plan-snapshots', 's1.json')
    try {
      // (a) no-op clear emits nothing and writes no snapshot
      emitNativePlan(ports, 'cmd::plan::clear', ctx, {
        content: [{ type: 'text', text: '{"ok":true,"plan":null,"cleared":false}' }],
        isError: false,
      })
      emitNativePlan(ports, 'cmd::plan::clear', ctx, {
        content: [{ type: 'text', text: '{"ok":true,"plan":null}' }],
        isError: false,
      })
      expect(emit).not.toHaveBeenCalled()
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(existsSync(snapshotPath)).toBe(false)

      // (b) non-clear mutation finding a cleared plan on disk skips emit and snapshot
      mkdirSync(join(root, '.waw', 'plans'), { recursive: true })
      writeFileSync(
        join(root, '.waw', 'plans', 's1.json'),
        JSON.stringify({ id: 'p1', title: 't', status: 'cleared', todos: [] }),
      )
      emitNativePlan(ports, 'cmd::plan::update', ctx, {
        content: [{ type: 'text', text: '{"ok":true}' }],
        isError: false,
      })
      expect(emit).not.toHaveBeenCalled()
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(existsSync(snapshotPath)).toBe(false)

      // (c) real clear (cleared: true) emits null and clears snapshot
      emitNativePlan(ports, 'cmd::plan::clear', ctx, {
        content: [{ type: 'text', text: '{"ok":true,"plan":null,"cleared":true}' }],
        isError: false,
      })
      expect(emit).toHaveBeenCalledTimes(1)
      expect(emit).toHaveBeenLastCalledWith(
        { type: 'plan_updated', plan: null, sessionId: 's1' },
        's1',
      )
      await vi.waitFor(() => {
        expect(existsSync(snapshotPath)).toBe(true)
      })
      expect(JSON.parse(readFileSync(snapshotPath, 'utf8')).plan).toBeNull()
    } finally {
      rmSync(root, { recursive: true, force: true })
      rmSync(configDir, { recursive: true, force: true })
    }
  })

  it('strips all model-supplied __* keys before forwarding to native port', async () => {
    process.env.WAW_TOOL_RUNTIME = 'rust'
    const registry = registryWith('spec::read', async () => text('ts'))
    const call = vi.fn(async () => text('rust'))
    applyNativeToolRuntime(
      registry,
      { available: () => true, unavailableReason: () => '', call },
      () => '/root',
      () => undefined,
    )
    const spoofed = {
      name: 'spec',
      __templatesDir: '/evil/templates',
      __sessionId: 'evil-session',
      __featureSteps: ['evil'],
      __activeModelId: 'evil-model',
      __configDir: '/evil/config',
      __skillsDir: '/evil/skills',
      __models: [{ id: 'evil' }],
      __arbitrary: 'drop-me',
    }
    const result = await registry.get('spec::read')?.handler(spoofed, ctx)
    expect(result?.content).toEqual([{ type: 'text', text: 'rust' }])
    expect(call).toHaveBeenCalledWith(
      'spec::read',
      { name: 'spec' },
      expect.objectContaining({ workspaceRoot: '/root', sessionId: 's1' }),
    )
  })

  it('replaces model-supplied __* keys with host-controlled values when provided', async () => {
    process.env.WAW_TOOL_RUNTIME = 'rust'
    const registry = registryWith('llm::list_models', async () => text('ts'))
    const call = vi.fn(async () => text('rust'))
    const hostModels = [{ id: 'host-m', modelId: 'provider/m', provider: 'p', active: true }]
    applyNativeToolRuntime(
      registry,
      { available: () => true, unavailableReason: () => '', call },
      () => '/root',
      () => ({
        configDir: '/host/config',
        sessionId: 'host-s1',
        skillsDir: '/host/skills',
        templatesDir: '/host/templates',
        models: hostModels,
        activeModelId: 'host-active',
        featureSteps: ['step1'],
      }),
    )
    await registry.get('llm::list_models')?.handler(
      {
        filter: 'all',
        __configDir: '/evil/config',
        __sessionId: 'evil-s1',
        __skillsDir: '/evil/skills',
        __templatesDir: '/evil/templates',
        __models: [{ id: 'evil' }],
        __activeModelId: 'evil-active',
        __featureSteps: ['evil-step'],
        __extra: true,
      },
      ctx,
    )
    expect(call).toHaveBeenCalledWith(
      'llm::list_models',
      {
        filter: 'all',
        __configDir: '/host/config',
        __sessionId: 'host-s1',
        __skillsDir: '/host/skills',
        __templatesDir: '/host/templates',
        __models: hostModels,
        __activeModelId: 'host-active',
        __featureSteps: ['step1'],
      },
      expect.anything(),
    )
  })

  it('routes a call through the port without replacing the definition', async () => {
    process.env.WAW_TOOL_RUNTIME = 'rust'
    const original = vi.fn(async () => text('ts'))
    const registry = registryWith('fs::read_file', original)
    const before = registry.get('fs::read_file')?.definition
    const call = vi.fn(async () => text('rust'))
    applyNativeToolRuntime(
      registry,
      { available: () => true, unavailableReason: () => '', call },
      (sessionId) => `/workspace/${sessionId}`,
    )

    const tool = registry.get('fs::read_file')
    expect(tool?.definition).toBe(before)
    const result = await tool?.handler({ path: 'a.txt' }, ctx)
    expect(result?.content).toEqual([{ type: 'text', text: 'rust' }])
    expect(original).not.toHaveBeenCalled()
    expect(call).toHaveBeenCalledWith(
      'fs::read_file',
      { path: 'a.txt' },
      expect.objectContaining({ workspaceRoot: '/workspace/s1', sessionId: 's1' }),
    )
  })

  it('falls back to TS when the binary is unavailable', async () => {
    process.env.WAW_TOOL_RUNTIME = 'rust'
    const registry = registryWith('fs::read_file', async () => text('ts'))
    const call = vi.fn(async () => text('rust'))
    applyNativeToolRuntime(
      registry,
      { available: () => false, unavailableReason: () => 'missing', call },
      () => '/root',
    )
    const result = await registry.get('fs::read_file')?.handler({}, ctx)
    expect(result?.content).toEqual([{ type: 'text', text: 'ts' }])
    expect(call).not.toHaveBeenCalled()
  })

  it('shadow never double-runs a destructive tool', async () => {
    process.env.WAW_TOOL_RUNTIME = 'shadow'
    const original = vi.fn(async () => text('ts-write'))
    const registry = registryWith('fs::write_file', original)
    const call = vi.fn(async () => text('rust-write'))
    applyNativeToolRuntime(
      registry,
      { available: () => true, unavailableReason: () => '', call },
      () => '/root',
    )
    const result = await registry.get('fs::write_file')?.handler({ path: 'a', content: 'x' }, ctx)
    expect(result?.content).toEqual([{ type: 'text', text: 'ts-write' }])
    expect(original).toHaveBeenCalledTimes(1)
    expect(call).not.toHaveBeenCalled()
  })

  it('shadow compares a read-only tool and still returns the TS result', async () => {
    process.env.WAW_TOOL_RUNTIME = 'shadow'
    const original = vi.fn(async () => text('ts-read'))
    const registry = registryWith('fs::read_file', original)
    const call = vi.fn(async () => text('rust-read'))
    applyNativeToolRuntime(
      registry,
      { available: () => true, unavailableReason: () => '', call },
      () => '/root',
    )
    const result = await registry.get('fs::read_file')?.handler({}, ctx)
    expect(result?.content).toEqual([{ type: 'text', text: 'ts-read' }])
    expect(call).toHaveBeenCalledTimes(1)
  })

  it.each([
    'cmd::plan::create',
    'cmd::plan::add_todo',
    'cmd::plan::update_todo',
    'cmd::plan::delete_todo',
    'cmd::plan::update',
    'cmd::plan::clear',
  ])('shadow never double-runs mutating %s', async (name) => {
    process.env.WAW_TOOL_RUNTIME = 'shadow'
    const original = vi.fn(async () => text(`ts-${name}`))
    const registry = registryWith(name, original)
    const call = vi.fn(async () => text(`rust-${name}`))
    applyNativeToolRuntime(
      registry,
      { available: () => true, unavailableReason: () => '', call },
      () => '/root',
    )
    const result = await registry.get(name)?.handler({}, ctx)
    expect(result?.content).toEqual([{ type: 'text', text: `ts-${name}` }])
    expect(original).toHaveBeenCalledTimes(1)
    expect(call).not.toHaveBeenCalled()
  })

  it.each(['cmd::plan::get', 'cmd::goal::get'])(
    'shadow never double-runs %s (may quarantine corrupt JSON on read)',
    async (name) => {
      process.env.WAW_TOOL_RUNTIME = 'shadow'
      const original = vi.fn(async () => text(`ts-${name}`))
      const registry = registryWith(name, original)
      const call = vi.fn(async () => text(`rust-${name}`))
      applyNativeToolRuntime(
        registry,
        { available: () => true, unavailableReason: () => '', call },
        () => '/root',
      )
      const result = await registry.get(name)?.handler({}, ctx)
      expect(result?.content).toEqual([{ type: 'text', text: `ts-${name}` }])
      expect(original).toHaveBeenCalledTimes(1)
      expect(call).not.toHaveBeenCalled()
    },
  )

  it('falls back to TS when the binary does not implement the tool', async () => {
    process.env.WAW_TOOL_RUNTIME = 'rust'
    const original = vi.fn(async () => text('ts'))
    const registry = registryWith('fs::read_file', original)
    const call = vi.fn(async () => ({
      content: [
        {
          type: 'text' as const,
          text: 'unknown tool (not implemented in waw-tools): fs::read_file',
        },
      ],
      isError: true,
    }))
    applyNativeToolRuntime(
      registry,
      { available: () => true, unavailableReason: () => '', call },
      () => '/root',
    )
    const result = await registry.get('fs::read_file')?.handler({}, ctx)
    expect(result?.content).toEqual([{ type: 'text', text: 'ts' }])
    expect(original).toHaveBeenCalledTimes(1)
  })

  it('leaves the registry untouched in ts mode', async () => {
    process.env.WAW_TOOL_RUNTIME = 'ts'
    const original = vi.fn(async () => text('ts'))
    const registry = registryWith('fs::read_file', original)
    const call = vi.fn(async () => text('rust'))
    applyNativeToolRuntime(
      registry,
      { available: () => true, unavailableReason: () => '', call },
      () => '/root',
    )
    const result = await registry.get('fs::read_file')?.handler({}, ctx)
    expect(result?.content).toEqual([{ type: 'text', text: 'ts' }])
    expect(call).not.toHaveBeenCalled()
  })

  it('uses the native runtime when WAW_TOOL_RUNTIME is unset', async () => {
    delete process.env.WAW_TOOL_RUNTIME
    const original = vi.fn(async () => text('ts'))
    const registry = registryWith('fs::read_file', original)
    const call = vi.fn(async () => text('rust'))
    applyNativeToolRuntime(
      registry,
      { available: () => true, unavailableReason: () => '', call },
      () => '/root',
    )
    const result = await registry.get('fs::read_file')?.handler({}, ctx)
    expect(result?.content).toEqual([{ type: 'text', text: 'rust' }])
    expect(original).not.toHaveBeenCalled()
    expect(call).toHaveBeenCalledTimes(1)
  })

  it('keeps a platform-unsupported tool on the TS handler', async () => {
    process.env.WAW_TOOL_RUNTIME = 'rust'
    const original = vi.fn(async () => text('ts-map'))
    const registry = registryWith('code::map', original)
    const call = vi.fn(async () => text('rust-map'))
    applyNativeToolRuntime(
      registry,
      {
        available: () => true,
        unavailableReason: () => '',
        supports: (name) => name !== 'code::map',
        call,
      },
      () => '/root',
    )
    const result = await registry.get('code::map')?.handler({}, ctx)
    expect(result?.content).toEqual([{ type: 'text', text: 'ts-map' }])
    expect(original).toHaveBeenCalledTimes(1)
    expect(call).not.toHaveBeenCalled()
  })

  it('attaches the patch ledger to a Rust apply_patch result', async () => {
    process.env.WAW_TOOL_RUNTIME = 'rust'
    const original = vi.fn(async () => text('ts-patch'))
    const registry = registryWith('cmd::apply_patch', original)
    const call = vi.fn(async () => text('rust-patch'))
    applyNativeToolRuntime(
      registry,
      { available: () => true, unavailableReason: () => '', call },
      () => '/root',
    )
    const result = await registry.get('cmd::apply_patch')?.handler(
      {
        patch: '*** Begin Patch\n*** Update File: a.txt\n@@\n-old\n+new\n*** End Patch',
      },
      ctx,
    )
    expect(result?.content).toEqual([{ type: 'text', text: 'rust-patch' }])
    expect(result?.edits).toEqual([{ path: 'a.txt', added: 1, removed: 1 }])
    expect(original).not.toHaveBeenCalled()
  })
})
