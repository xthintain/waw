import { afterEach, describe, expect, it, vi } from 'vitest'
import { ToolRegistry } from '../../tool-registry.js'
import type { CallToolResult, ToolContext } from '../../types.js'
import { applyNativeToolRuntime } from './native-runtime.js'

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
