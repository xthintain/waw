// 内置工具 remote_agent_daemon 单测：验证转发到 <agentId>:daemon 的 method/参数与响应解析。
import { describe, expect, it, vi } from 'vitest'
import { ToolRegistry } from '../src/business/tools/surface/tool-registry'
import { registerRemoteAgentDaemonTool } from '../src/business/tools/host/remote-agent-daemon.tool'
import type { RemoteAgentHub } from '../src/business/remote/remote-agent-hub'

function ctx() {
  return {
    requestId: 'r1',
    signal: new AbortController().signal,
  } as never
}

function call(registry: ToolRegistry, name: string, args: unknown) {
  const tool = registry.get(name)!
  return tool.handler(args, ctx())
}

describe('misc::remote_agent_daemon', () => {
  it('status 转发到 <agentId>:daemon 并解析 result', async () => {
    const hub = {
      call: vi.fn(async () => ({
        id: 'x',
        ok: true,
        result: {
          daemon: 'alive',
          agentId: 'pod-a:daemon',
          worker: { state: 'running', pid: 123 },
        },
      })),
    } as unknown as RemoteAgentHub

    const registry = new ToolRegistry()
    registerRemoteAgentDaemonTool(registry, hub)

    const r = await call(registry, 'misc::remote_agent_daemon', {
      agentId: 'pod-a',
      action: 'status',
    })
    expect(hub.call).toHaveBeenCalledWith('pod-a:daemon', 'daemon_status', {}, expect.anything())
    expect(r.isError).toBeFalsy()
    const text = (r.content[0] as { text: string }).text
    expect(text).toContain('"agentId": "pod-a"')
    expect(text).toContain('"daemon": "pod-a:daemon"')
  })

  it('stop 转发 daemon_stop', async () => {
    const hub = {
      call: vi.fn(async () => ({ id: 'x', ok: true, result: { worker: 'stopped' } })),
    } as unknown as RemoteAgentHub
    const registry = new ToolRegistry()
    registerRemoteAgentDaemonTool(registry, hub)
    await call(registry, 'misc::remote_agent_daemon', { agentId: 'node-7', action: 'stop' })
    expect(hub.call).toHaveBeenCalledWith('node-7:daemon', 'daemon_stop', {}, expect.anything())
  })

  it('start/restart 转发', async () => {
    const hub = {
      call: vi.fn(async () => ({ id: 'x', ok: true, result: { worker: 'started' } })),
    } as unknown as RemoteAgentHub
    const registry = new ToolRegistry()
    registerRemoteAgentDaemonTool(registry, hub)
    await call(registry, 'misc::remote_agent_daemon', { agentId: 'pod-a', action: 'restart' })
    expect(hub.call).toHaveBeenCalledWith('pod-a:daemon', 'daemon_restart', {}, expect.anything())
  })

  it('agentId 缺失或离线时返回 error', async () => {
    const hub = {
      call: vi.fn(async () => {
        throw new Error('remote agent offline: pod-a:daemon')
      }),
    } as unknown as RemoteAgentHub
    const registry = new ToolRegistry()
    registerRemoteAgentDaemonTool(registry, hub)

    const r = await call(registry, 'misc::remote_agent_daemon', {
      agentId: 'pod-a',
      action: 'status',
    })
    expect(r.isError).toBe(true)
    expect((r.content[0] as { text: string }).text).toContain('offline')
  })

  it('非法 action 返回 error', async () => {
    const hub = { call: vi.fn() } as unknown as RemoteAgentHub
    const registry = new ToolRegistry()
    registerRemoteAgentDaemonTool(registry, hub)
    const r = await call(registry, 'misc::remote_agent_daemon', { agentId: 'a', action: 'bad' })
    expect(r.isError).toBe(true)
    expect(hub.call).not.toHaveBeenCalled()
  })
})
