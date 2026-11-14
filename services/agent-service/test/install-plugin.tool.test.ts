import { describe, expect, it, vi } from 'vitest'
import { ToolRegistry } from '../src/business/tools/surface/tool-registry'
import { registerBuiltinTools } from '../src/business/tools'
import {
  createInstallPluginHandler,
  installPluginTool,
  registerInstallPluginTool,
} from '../src/business/tools/surface/install-plugin.tool'
import type { PluginHubService } from '../src/business/plugin-hub/plugin-hub.service'

describe('install_plugin tool', () => {
  it('注册并调用 hub.agentInstall', async () => {
    const hub = {
      agentInstall: vi.fn(async () => ({
        id: 'p1',
        kind: 'mcp',
        name: 'mem',
        config: { packageRef: '@modelcontextprotocol/server-memory' },
        status: 'connected',
        toolCount: 2,
        tools: [{ name: 'read_graph' }, { name: 'search_nodes' }],
        installedAt: '',
        updatedAt: '',
      })),
    } as unknown as PluginHubService

    const registry = new ToolRegistry()
    registerBuiltinTools(registry)
    registerInstallPluginTool(registry, hub)

    const handler = registry.get('plugin::install')!.handler
    const r = await handler(
      { ref: '@modelcontextprotocol/server-memory', name: 'mem' },
      { requestId: 'r1', signal: new AbortController().signal },
    )
    expect(hub.agentInstall).toHaveBeenCalledWith(
      expect.objectContaining({ ref: '@modelcontextprotocol/server-memory', requestedBy: 'agent' }),
    )
    expect(r.isError).toBeFalsy()
    expect((r.content[0] as { text: string }).text).toContain('read_graph')
  })

  it('createInstallPluginHandler 错误时 isError', async () => {
    const hub = {
      agentInstall: vi.fn(async () => {
        throw new Error('plugin name already exists')
      }),
    } as unknown as PluginHubService
    const handler = createInstallPluginHandler(hub)
    const r = await handler(
      { ref: 'pkg' },
      { requestId: 'r1', signal: new AbortController().signal },
    )
    expect(r.isError).toBe(true)
  })

  it('owner/repo 走 installGithub，@scope/pkg 仍走 agentInstall', async () => {
    const entry = {
      id: 'g1',
      kind: 'skill',
      name: 'pdf',
      config: { githubRepo: 'acme/books', githubRef: 'main', subdir: 'skills/pdf' },
      status: 'installed',
      toolCount: 0,
      tools: [],
      installedAt: '',
      updatedAt: '',
    }
    const hub = {
      agentInstall: vi.fn(async () => entry),
      installGithub: vi.fn(async () => entry),
    } as unknown as PluginHubService
    const handler = createInstallPluginHandler(hub)
    const ctx = { requestId: 'r1', signal: new AbortController().signal }

    await handler({ ref: 'acme/books/skills/pdf' }, ctx)
    expect(hub.installGithub).toHaveBeenCalledWith(
      expect.objectContaining({ ref: 'acme/books/skills/pdf' }),
    )
    expect(hub.agentInstall).not.toHaveBeenCalled()

    await handler({ ref: '@acme/pkg', source: 'npm' }, ctx)
    expect(hub.agentInstall).toHaveBeenCalledWith(
      expect.objectContaining({ ref: '@acme/pkg', requestedBy: 'agent' }),
    )
  })

  it('clawhub: 前缀与 source=clawhub 走 installClawhub', async () => {
    const entry = {
      id: 'c1',
      kind: 'skill',
      name: 'pdf',
      config: { clawhubRef: 'awspace/pdf', clawhubVersion: '0.1.0' },
      status: 'installed',
      toolCount: 0,
      tools: [],
      installedAt: '',
      updatedAt: '',
    }
    const hub = {
      agentInstall: vi.fn(async () => entry),
      installGithub: vi.fn(async () => entry),
      installClawhub: vi.fn(async () => entry),
    } as unknown as PluginHubService
    const handler = createInstallPluginHandler(hub)
    const ctx = { requestId: 'r1', signal: new AbortController().signal }

    await handler({ ref: 'clawhub:awspace/pdf' }, ctx)
    expect(hub.installClawhub).toHaveBeenCalledWith(
      expect.objectContaining({ ref: 'clawhub:awspace/pdf' }),
    )
    expect(hub.installGithub).not.toHaveBeenCalled()

    await handler({ ref: 'awspace/pdf', source: 'clawhub' }, ctx)
    expect(hub.installClawhub).toHaveBeenCalledTimes(2)
    expect(hub.agentInstall).not.toHaveBeenCalled()
  })

  it('installPluginTool 定义含 ref 参数', () => {
    expect(installPluginTool.name).toBe('plugin::install')
    expect(installPluginTool.inputSchema.required).toContain('ref')
  })
})
