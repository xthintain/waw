/**
 * The plugin API's two promises.
 *
 * A plugin file has no `node_modules` above it, so it must not branch on which
 * host (CLI, desktop kernel, desktop UI) evaluated it: every member is present,
 * and one the host cannot honour REFUSES in words rather than throwing. The other
 * half is the opposite direction — when the host does supply a service, the api
 * must be a transparent pass-through, because a wrapper that swallowed the answer
 * would make a working primitive look broken.
 */
import { describe, expect, it, vi } from 'vitest'
import { createPluginApi } from './api.js'
import { EMPTY_MODULE_HANDLE } from './loader.js'
import { EMPTY_TOOL_HANDLE } from './tool-handle.js'
import type { PluginApi, PluginServices } from './api.js'
import type { PluginHost } from './host.js'
import type { MountRequest } from './model.js'

function host(): PluginHost & { mounted: MountRequest[] } {
  const mounted: MountRequest[] = []
  return {
    mounted,
    mount: (req) => void mounted.push(req),
    status: () => {},
    unmount: () => {},
    open: () => {},
    close: () => {},
    closeOf: () => () => {},
  }
}

function build(services?: Partial<PluginServices>): PluginApi {
  return createPluginApi({
    name: 'probe',
    host: host(),
    servers: () => [
      {
        id: 'plugin:x',
        name: 'x',
        transport: 'stdio',
        state: 'active',
        toolCount: 1,
        pids: [],
        enabled: true,
        origin: 'test',
      },
    ],
    addServer: async () => ({ ok: true }),
    tools: EMPTY_TOOL_HANDLE,
    modules: EMPTY_MODULE_HANDLE,
    ...(services ? { services } : {}),
  })
}

describe('a host that cannot honour a service', () => {
  const api = build()

  it('refuses a prompt section by name, instead of pretending', () => {
    const res = api.prompt.section('mine', 'text')
    expect(res.ok).toBe(false)
    expect(res.reason).toContain('mine')
    expect(api.prompt.sections()).toEqual({})
  })

  it('refuses to store and answers empty reads', async () => {
    expect(await api.store.get('k')).toBeUndefined()
    expect(await api.store.all()).toEqual({})
    const set = await api.store.set('k', 1)
    expect(set.ok).toBe(false)
    expect(set.reason).toBeTruthy()
    await expect(api.store.delete('k')).resolves.toBeUndefined()
  })

  it('reports no model and no session rather than inventing one', () => {
    expect(api.llm.info()).toBeNull()
    expect(api.session.info()).toBeNull()
  })

  it('has an unsubscribe that is safe to call', () => {
    const off = api.events.on('*', () => {})
    expect(typeof off).toBe('function')
    expect(() => off()).not.toThrow()
  })

  it('still gives real timers, because a timer is a timer', () => {
    vi.useFakeTimers()
    try {
      const fired = vi.fn()
      api.timers.timeout(fired, 100)
      vi.advanceTimersByTime(99)
      expect(fired).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1)
      expect(fired).toHaveBeenCalledTimes(1)

      const ticks = vi.fn()
      const cancel = api.timers.interval(ticks, 50)
      vi.advanceTimersByTime(100)
      expect(ticks).toHaveBeenCalledTimes(2)
      cancel()
      vi.advanceTimersByTime(100)
      expect(ticks).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('declares the capabilities it actually wires', () => {
    expect(build().capabilities).toEqual({
      tools: true,
      modules: true,
      servers: true,
      ui: true,
      extras: false,
    })
  })
})

describe('a host that does supply the services', () => {
  it('passes every call through and returns the real answer', async () => {
    const sections: Record<string, string> = {}
    const saved: Array<[string, unknown]> = []
    const services: PluginServices = {
      prompt: {
        section: (id, text) => {
          if (text === null) delete sections[id]
          else sections[id] = text
          return { ok: true }
        },
        sections: () => ({ ...sections }),
      },
      store: {
        get: async <T>(key: string): Promise<T | undefined> =>
          saved.find(([k]) => k === key)?.[1] as T | undefined,
        set: async (key, value) => {
          saved.push([key, value])
          return { ok: true }
        },
        delete: async (key) => {
          const at = saved.findIndex(([k]) => k === key)
          if (at >= 0) saved.splice(at, 1)
        },
        all: async () => Object.fromEntries(saved),
      },
      timers: { timeout: () => () => {}, interval: () => () => {} },
      events: {
        on: (_type, fn) => {
          fn({ type: 'block' })
          return () => {}
        },
      },
      llm: () => ({ model: 'm1', wireFormat: 'anthropic_messages' }),
      session: () => ({ sessionId: 's1', messages: 3 }),
    }
    const api = build(services)

    expect(api.prompt.section('rules', 'be brief').ok).toBe(true)
    expect(api.prompt.sections()).toEqual({ rules: 'be brief' })
    api.prompt.section('rules', null)
    expect(api.prompt.sections()).toEqual({})

    await api.store.set('n', 7)
    expect(await api.store.get('n')).toBe(7)
    expect(await api.store.all()).toEqual({ n: 7 })
    await api.store.delete('n')
    expect(await api.store.get('n')).toBeUndefined()

    const seen: unknown[] = []
    api.events.on('block', (e) => seen.push(e))
    expect(seen).toEqual([{ type: 'block' }])

    expect(api.llm.info()).toEqual({ model: 'm1', wireFormat: 'anthropic_messages' })
    expect(api.session.info()).toEqual({ sessionId: 's1', messages: 3 })
  })

  it('lets the caller report a narrower capability set', () => {
    const api = createPluginApi({
      name: 'kernel-half',
      host: host(),
      servers: () => [],
      addServer: async () => ({ ok: true }),
      tools: EMPTY_TOOL_HANDLE,
      modules: EMPTY_MODULE_HANDLE,
      capabilities: { ui: false, extras: true },
    })
    expect(api.capabilities.ui).toBe(false)
    expect(api.capabilities.extras).toBe(true)
  })
})

describe('the surface around the services', () => {
  it('names the plugin and delegates mount/status/unmount/servers/addServer', async () => {
    const h = host()
    const added: unknown[] = []
    const api = createPluginApi({
      name: 'delegate',
      host: h,
      servers: () => [
        {
          id: 'plugin:y',
          name: 'y',
          transport: 'stdio',
          state: 'active',
          toolCount: 2,
          pids: [],
          enabled: true,
          origin: 'test',
        },
      ],
      addServer: async (draft) => {
        added.push(draft)
        return { ok: true }
      },
      tools: EMPTY_TOOL_HANDLE,
      modules: EMPTY_MODULE_HANDLE,
    })
    const req: MountRequest = {
      uiId: 'delegate.panel',
      plugin: 'delegate',
      title: 'delegate',
      slot: 'panel',
      lifecycle: 'boot',
      pids: [],
      render: () => null,
    }
    api.mount(req)
    api.unmount('delegate.panel')
    expect(h.mounted).toEqual([req])
    expect(api.name).toBe('delegate')
    expect(api.servers()).toHaveLength(1)
    expect(
      await api.addServer({ id: 'srv', name: 'srv', transport: 'stdio', command: 'x' }),
    ).toEqual({
      ok: true,
    })
    expect(added).toHaveLength(1)
  })

  it('hands over a UI kit, so a .mjs plugin needs no imports', () => {
    const api = build()
    expect(typeof api.ui.h).toBe('function')
    expect(api.ui.Box).toBeTruthy()
    expect(api.ui.Text).toBeTruthy()
    expect(typeof api.ui.useState).toBe('function')
  })
})
