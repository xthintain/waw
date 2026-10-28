/**
 * The remote plugin against a fake host: the tool the model sees, the module the
 * host mounts its routes on, and what unload takes back.
 *
 * The hub itself has its own tests; what is pinned here is the wiring — that the
 * tool addresses `<agentId>:daemon`, that a refusal reads like the web's, and
 * that a CLI build does not offer a control plane it cannot serve.
 */
import { describe, expect, it } from 'vitest'
import type { BundledHost, ToolDefinition, ToolHandler } from '../../plugin/bundled.js'
import type { ModuleDeclaration } from '../../plugin/module-handle.js'
import type { PluginApi } from '../../plugin/api.js'
import type { ToolContext } from '../../agent/types.js'
import { remotePlugin, type RemoteModuleApi } from './index.js'

interface Harness {
  host: BundledHost
  declared: ModuleDeclaration[]
  call: (args: Record<string, unknown>) => Promise<unknown>
  has: (name: string) => boolean
  teardown: () => void
}

function harness(mode: 'cli' | 'desktop'): Harness {
  const handlers = new Map<string, ToolHandler>()
  const declared: ModuleDeclaration[] = []
  const api = {
    modules: {
      declare(spec: ModuleDeclaration) {
        declared.push(spec)
        return { ok: true }
      },
    },
  } as unknown as PluginApi

  const host = {
    tools: {
      register: (def: ToolDefinition, handler: ToolHandler) => {
        handlers.set(def.name, handler)
        return { ok: true }
      },
      unregister: (name: string) => handlers.delete(name),
      call: async () => ({ content: [] }),
    },
    paths: { workspaceRoot: '/tmp', configDir: '/tmp' },
    session: { setTitle: () => {} },
    mode,
    emit: () => {},
    wake: async () => ({ ok: true }),
    nested: async () => ({ ok: true }),
  } as unknown as BundledHost

  const teardown = remotePlugin.factory(api, host) as () => void
  const ctx: ToolContext = {
    requestId: 'test',
    signal: new AbortController().signal,
    workspaceRoot: '/tmp',
  }
  return {
    host,
    declared,
    has: (name) => handlers.has(name),
    call: async (args) => {
      const handler = handlers.get('misc::remote_agent_daemon')
      if (!handler) throw new Error('remote daemon tool not registered')
      return handler(args, ctx)
    },
    teardown,
  }
}

function json(result: unknown): Record<string, unknown> {
  const content = (result as { content: { text: string }[] }).content
  return JSON.parse(content[0]!.text) as Record<string, unknown>
}

describe('remote plugin', () => {
  it('declares the module with the hub as its api', () => {
    const h = harness('desktop')
    expect(h.declared).toHaveLength(1)
    const spec = h.declared[0]!
    expect(spec.id).toBe('remote')
    expect(spec.owns?.tools).toEqual(['misc::remote_agent_daemon'])
    expect((spec.api as RemoteModuleApi).hub.listOnline()).toEqual([])
    h.teardown()
  })

  it('routes the tool to the daemon id and returns its result', async () => {
    const h = harness('desktop')
    const { hub } = h.declared[0]!.api as RemoteModuleApi
    hub.register({ agentId: 'pod-a:daemon', token: 'tok' })

    const pending = h.call({ agentId: 'pod-a', action: 'status' })
    const batch = await hub.poll('pod-a:daemon', 'tok', 50)
    expect(batch.map((r) => r.method)).toEqual(['daemon_status'])
    hub.reply('pod-a:daemon', 'tok', [
      { id: batch[0]!.id, ok: true, result: { worker: 'running' } },
    ])

    expect(json(await pending)).toMatchObject({
      agentId: 'pod-a',
      daemon: 'pod-a:daemon',
      method: 'daemon_status',
      result: { worker: 'running' },
    })
    h.teardown()
  })

  it('reports an offline daemon with the web hint', async () => {
    const h = harness('desktop')
    const result = await h.call({ agentId: 'pod-b', action: 'restart' })
    expect((result as { isError?: boolean }).isError).toBe(true)
    expect(json(result)).toMatchObject({
      error: 'remote agent offline: pod-b:daemon',
      hint: '确认远程 agent 已以 --daemon 方式运行（存在 agentId:daemon 连接）',
    })
    h.teardown()
  })

  it('rejects a daemon-side failure without dropping the id', async () => {
    const h = harness('desktop')
    const { hub } = h.declared[0]!.api as RemoteModuleApi
    hub.register({ agentId: 'pod-a:daemon', token: 'tok' })
    const pending = h.call({ agentId: 'pod-a', action: 'stop' })
    const batch = await hub.poll('pod-a:daemon', 'tok', 50)
    hub.reply('pod-a:daemon', 'tok', [{ id: batch[0]!.id, ok: false, error: 'no worker' }])
    const result = await pending
    expect((result as { isError?: boolean }).isError).toBe(true)
    expect(json(result)).toMatchObject({
      error: 'daemon rpc failed: no worker',
      daemon: 'pod-a:daemon',
    })
    h.teardown()
  })

  it('validates the agent id and the action before any RPC', async () => {
    const h = harness('desktop')
    expect(json(await h.call({ action: 'status' }))).toMatchObject({ error: 'agentId required' })
    expect(json(await h.call({ agentId: 'a', action: 'explode' }))).toMatchObject({
      error: 'action must be one of status, stop, start, restart',
    })
    h.teardown()
  })

  it('unregisters the tool and disposes the hub on unload', async () => {
    const h = harness('desktop')
    const { hub } = h.declared[0]!.api as RemoteModuleApi
    hub.register({ agentId: 'a:daemon', token: 't' })
    h.teardown()
    expect(h.has('misc::remote_agent_daemon')).toBe(false)
    await expect(hub.call('a:daemon', 'daemon_status')).rejects.toThrow('offline')
  })

  it('offers no tool in the CLI, where nothing can register', () => {
    const h = harness('cli')
    expect(h.has('misc::remote_agent_daemon')).toBe(false)
    // The module is still declared, so /modules describes the build honestly.
    expect(h.declared[0]?.id).toBe('remote')
    expect(h.declared[0]?.owns).toBeUndefined()
    h.teardown()
  })
})
