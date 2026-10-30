/**
 * The executor's routing gate — built-in tools and external tools are different
 * paths, and the boundary between them is enforced here.
 *
 * Built-ins live in the registry and are always callable. External tools live in
 * the plugin hub and are callable only after `tool::load`. The executor is where
 * a name is resolved to one path or the other — and where a call that has not
 * been loaded is refused BEFORE anything external is started.
 *
 * That refusal is what makes `load` mean something. Without it, the split is
 * decoration: the model could call any tool whose name it guessed.
 */
import { describe, expect, it, vi } from 'vitest'
import { ToolExecutor } from '../src/agent/tool-executor.js'
import { ToolRegistry } from '../src/agent/tool-registry.js'
import { RunToolSurface } from '../src/agent/tool-surface.js'
import type { ToolContext } from '../src/agent/types.js'

const ctx = (): ToolContext => ({
  requestId: 'r1',
  signal: new AbortController().signal,
  workspaceRoot: '/w',
})

const textOf = (r: { content: Array<{ type: string; text?: string }> }) =>
  (r.content[0] as { text: string }).text

function setup(over: { extern?: unknown } = {}) {
  const registry = new ToolRegistry()
  registry.register(
    { name: 'shell::exec', description: 'run', inputSchema: { type: 'object' } },
    async () => ({ content: [{ type: 'text', text: 'builtin ran' }] }),
  )
  const surface = new RunToolSurface(registry)
  const executor = new ToolExecutor(registry, surface, over.extern as never)
  return { registry, surface, executor }
}

/** A hub stand-in: remembers which tools are loaded. */
function fakeExtern(loaded: string[] = []) {
  return {
    isLoaded: vi.fn((n: string) => loaded.includes(n)),
    call: vi.fn(async (n: string) => ({ content: [{ type: 'text', text: `extern ran ${n}` }] })),
    load: vi.fn(async () => ({ loaded: [], skipped: [] })),
    search: vi.fn(() => []),
    status: vi.fn(() => []),
  }
}

describe('ToolExecutor — a built-in tool takes the built-in path', () => {
  it('runs a registered built-in', async () => {
    const { executor } = setup()
    const r = await executor.call('shell::exec', {}, ctx())
    expect(textOf(r)).toBe('builtin ran')
  })

  it('never consults the plugin hub for a built-in', async () => {
    // The ecosystem must not be in the path of a built-in call — if it were, a
    // plugin problem could break `shell::exec`.
    const extern = fakeExtern()
    const { executor } = setup({ extern })
    await executor.call('shell::exec', {}, ctx())
    expect(extern.call).not.toHaveBeenCalled()
  })

  it('refuses an unknown name', async () => {
    const { executor } = setup()
    const r = await executor.call('ghost', {}, ctx())
    expect(r.isError).toBe(true)
    expect(textOf(r)).toMatch(/not registered/)
  })

  it('refuses a disabled tool', async () => {
    const { surface, executor } = setup()
    surface.disable('shell::exec')
    const r = await executor.call('shell::exec', {}, ctx())
    expect(r.isError).toBe(true)
    expect(textOf(r)).toMatch(/disabled/)
  })
})

describe('ToolExecutor — an external tool takes the plugin path', () => {
  it('routes a LOADED external tool to the hub', async () => {
    const extern = fakeExtern(['read_file'])
    const { executor } = setup({ extern })
    const r = await executor.call('read_file', { path: 'x' }, ctx())
    expect(extern.call).toHaveBeenCalledWith('read_file', { path: 'x' })
    expect(textOf(r)).toBe('extern ran read_file')
  })

  it('refuses an external tool that was never loaded', async () => {
    // The gate. A name the hub knows but that nobody loaded must not run.
    const extern = fakeExtern([]) // known-but-not-loaded is indistinguishable
    const { executor } = setup({ extern })
    const r = await executor.call('read_file', {}, ctx())
    expect(r.isError).toBe(true)
    expect(extern.call).not.toHaveBeenCalled()
  })

  it('says how to make it callable, rather than just refusing', async () => {
    // "not registered" would send the model hunting for a typo; the real answer
    // is that it needs loading first.
    const extern = fakeExtern([])
    const { executor } = setup({ extern })
    const r = await executor.call('read_file', {}, ctx())
    expect(textOf(r)).toMatch(/tool::load|not loaded/i)
  })

  it('works with no plugin hub at all (a pure built-in session)', async () => {
    const { executor } = setup()
    const r = await executor.call('read_file', {}, ctx())
    expect(r.isError).toBe(true)
    expect(textOf(r)).toMatch(/not registered/)
  })

  it('surfaces an external failure as an error result, not a dead run', async () => {
    const extern = fakeExtern(['read_file'])
    extern.call.mockRejectedValueOnce(new Error('server died'))
    const { executor } = setup({ extern })
    const r = await executor.call('read_file', {}, ctx())
    expect(r.isError).toBe(true)
  })
})

describe('ToolExecutor — the gate order', () => {
  it('checks disabled before routing, so a disabled external tool never runs', async () => {
    const extern = fakeExtern(['read_file'])
    const { surface, executor } = setup({ extern })
    surface.disable('read_file')
    const r = await executor.call('read_file', {}, ctx())
    expect(r.isError).toBe(true)
    expect(extern.call).not.toHaveBeenCalled()
  })
})

/**
 * A nested run (cmd::subagent, a workflow Agent node) builds its OWN executor so
 * it gets a private edit ledger — but the stages plugins insert describe the
 * TOOL CALL, not one executor. Without inheriting them a subagent of a REMOTE
 * conversation ran its shell/fs tools locally with the remote path as cwd.
 */
describe('ToolExecutor — a nested executor keeps the plugin stages', () => {
  it('runs the inherited stage but its own terminal', async () => {
    const parentRegistry = new ToolRegistry()
    parentRegistry.register(
      { name: 'shell::exec', description: 'run', inputSchema: { type: 'object' } },
      async () => ({ content: [{ type: 'text', text: 'parent ran' }] }),
    )
    const parent = new ToolExecutor(parentRegistry, new RunToolSurface(parentRegistry))
    parent.toolCall.insert({
      id: 'remote-exec',
      stage: (call, next) =>
        next(call).then((r) => ({
          ...r,
          content: [{ type: 'text' as const, text: `routed:${textOf(r)}` }],
        })),
    })

    const childRegistry = new ToolRegistry()
    childRegistry.register(
      { name: 'shell::exec', description: 'run', inputSchema: { type: 'object' } },
      async () => ({ content: [{ type: 'text', text: 'child ran' }] }),
    )
    const child = new ToolExecutor(childRegistry, new RunToolSurface(childRegistry))
    child.inheritStagesFrom(parent)

    // The stage runs (remote routing) and the call still lands on the CHILD's
    // tool, not the parent's — the point of a separate executor.
    expect(textOf(await child.call('shell::exec', {}, ctx()))).toBe('routed:child ran')
    expect(child.toolCall.ids()).toEqual(['remote-exec'])
    // The parent is untouched by the child's inheritance.
    expect(parent.toolCall.ids()).toEqual(['remote-exec'])
  })
})
