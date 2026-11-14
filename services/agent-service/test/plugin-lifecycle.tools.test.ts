// 插件生命周期工具单测。
import { describe, expect, it, vi } from 'vitest'
import { ToolRegistry } from '../src/business/tools/surface/tool-registry'
import { registerPluginLifecycleTools } from '../src/business/tools/surface/plugin-lifecycle.tools'
import type { PluginHubService } from '../src/business/plugin-hub/plugin-hub.service'

describe('plugin lifecycle tools', () => {
  it('list / configure / reload / uninstall 调 hub', async () => {
    const hub = {
      list: vi.fn(() => [
        {
          id: 'p1',
          kind: 'mcp',
          name: 'demo',
          config: { packageRef: 'demo', installPath: 'data/plugins/p1' },
          status: 'connected',
          toolCount: 1,
          tools: [{ name: 't1' }],
          installedAt: '',
          updatedAt: '',
        },
      ]),
      get: vi.fn(() => ({
        id: 'p1',
        kind: 'mcp',
        name: 'demo',
        config: { packageRef: 'demo', installSource: 'npm', env: {} },
        status: 'connected',
        toolCount: 0,
        tools: [],
        readonly: false,
        installedAt: '',
        updatedAt: '',
      })),
      update: vi.fn(async () => ({
        id: 'p1',
        kind: 'mcp',
        name: 'demo2',
        config: { packageRef: 'demo', version: '2.0.0' },
        status: 'connected',
        toolCount: 0,
        tools: [],
        installedAt: '',
        updatedAt: '',
      })),
      reloadOne: vi.fn(async () => ({
        id: 'p1',
        kind: 'mcp',
        name: 'demo',
        config: {},
        status: 'connected',
        toolCount: 0,
        tools: [],
        installedAt: '',
        updatedAt: '',
      })),
      reloadAll: vi.fn(async () => []),
      remove: vi.fn(async () => undefined),
    } as unknown as PluginHubService

    const registry = new ToolRegistry()
    registerPluginLifecycleTools(registry, hub)

    const listR = await registry.get('plugin::list')!.handler(
      {},
      {
        requestId: 'r',
        signal: new AbortController().signal,
      },
    )
    expect((listR.content[0] as { text: string }).text).toContain('demo')

    await registry
      .get('plugin::configure')!
      .handler(
        { id: 'p1', name: 'demo2', version: '2.0.0', env: { K: 'v' } },
        { requestId: 'r', signal: new AbortController().signal },
      )
    expect(hub.update).toHaveBeenCalled()

    await registry
      .get('plugin::reload')!
      .handler({ id: 'p1' }, { requestId: 'r', signal: new AbortController().signal })
    expect(hub.reloadOne).toHaveBeenCalledWith('p1')

    await registry
      .get('plugin::uninstall')!
      .handler({ id: 'p1' }, { requestId: 'r', signal: new AbortController().signal })
    expect(hub.remove).toHaveBeenCalledWith('p1')
  })
})
