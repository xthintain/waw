/**
 * Remote: the control plane for Go agents that dial IN, as a plugin.
 *
 * WHY IT IS A PLUGIN
 *
 * The web agent keeps `RemoteAgentHub` in `business/remote/` and routes
 * `misc::remote_agent_daemon` through it. Here the hub is a mechanism with one
 * consumer (that tool) and one inbound surface (the desktop host's HTTP routes),
 * so it lives where the rest of the mechanisms do: it can be switched off, and
 * when it is, the tool disappears with it and no request is left pointing at a
 * control plane that is not there.
 *
 * WHAT CHANGES FROM THE WEB
 *
 * The transport. The web hub is a registry over an already-open WebSocket; this
 * one queues requests and hands them to an agent's long poll, because the TUI
 * host is an HTTP server and the Go agent now speaks `--dial-http`. Callers see
 * the same thing either way: address by `agentId`, get one response.
 *
 * WHERE THE AGENT TALKS TO US
 *
 * `tui/src/host/http-host.ts` mounts `/remote/agents/{register,poll,reply}` and
 * reaches the hub through `feed.moduleApi('remote')` — the same seam the
 * workflow panel uses for runs. The plugin does not import the host, and the
 * host does not import this file.
 *
 * NO INBOUND SURFACE IN THE CLI
 *
 * A terminal session has no HTTP server, so nothing can register. The module is
 * still declared (so `/modules` tells the truth about what this build contains),
 * but the tool is not registered: offering the model a control plane it cannot
 * reach would be a surface that only ever refuses.
 */
import type { BundledPlugin } from '../../plugin/bundled.js'
import type { ToolDefinition } from '../../agent/types.js'
import { jsonResult } from '../../agent/tools/_result.js'
import { RemoteAgentHub, type RemoteResponse } from '../../remote/hub.js'
import { remoteToolRouting, type RemoteToolRouting } from '../../agent/remote/routing.js'

const REMOTE_MODULE_ID = 'remote'
const DAEMON_TOOL = 'misc::remote_agent_daemon'
const ACTIONS = ['status', 'stop', 'start', 'restart'] as const

const daemonTool: ToolDefinition = {
  name: DAEMON_TOOL,
  description:
    '控制远程 Go agent 的守护进程：可 stop 其 worker（保留 daemon 常驻）、start/restart 重启 worker、status 查询，按 agentId 指定目标。',
  inputSchema: {
    type: 'object',
    properties: {
      agentId: { type: 'string', description: '目标远程 agent id（如 pod-a）' },
      action: {
        type: 'string',
        enum: [...ACTIONS],
        description:
          'status=查询; stop=关闭worker(留daemon); start=经daemon拉起worker; restart=重启worker',
      },
    },
    required: ['agentId', 'action'],
  },
  usage: '控制远程 Go agent 的守护进程：status/stop/start/restart，按 agentId 指定目标。',
  source: 'builtin',
  category: 'misc',
}

export interface RemoteModuleApi {
  hub: RemoteAgentHub
  /**
   * Where workspace-scoped tools go when the conversation is remote-bound.
   *
   * The desktop shell's bridge plugin installs the SSH transport here. Exposing
   * it through the module (rather than a new global) means switching the remote
   * module off also takes the transport away, and the kernel can tell the model
   * which tools are actually available instead of advertising dead ones.
   */
  routing: RemoteToolRouting
}

export const remotePlugin: BundledPlugin = {
  name: REMOTE_MODULE_ID,
  summary: '远端 Go agent 控制面（HTTP 长轮询 hub）+ 守护进程控制工具（misc::remote_agent_daemon）',
  factory(api, host) {
    const hub = new RemoteAgentHub()
    const desktop = host.mode === 'desktop'

    api.modules.declare({
      id: REMOTE_MODULE_ID,
      summary: desktop
        ? '远端 Go agent 控制面：agent 经 /remote/agents/* 长轮询接入，按 agentId 路由 RPC（守护进程控制、agentWs 目标）。关掉则工具消失且在线 agent 全部下线。'
        : '远端 Go agent 控制面的 hub 实现；终端模式没有 HTTP 接入面，因此不向模型提供 misc::remote_agent_daemon。',
      ...(desktop ? { owns: { tools: [DAEMON_TOOL] } } : {}),
      // The desktop host's `/remote/agents/*` routes read the hub from here.
      api: { hub, routing: remoteToolRouting } satisfies RemoteModuleApi,
    })

    if (desktop) {
      host.tools.register(daemonTool, async (args) => {
        const agentId = String(args.agentId ?? '').trim()
        const action = String(args.action ?? '').trim()
        if (!agentId) return jsonResult({ error: 'agentId required' }, true)
        if (!(ACTIONS as readonly string[]).includes(action)) {
          return jsonResult({ error: `action must be one of ${ACTIONS.join(', ')}` }, true)
        }
        // The daemon registers itself as `<agentId>:daemon`; that is the id the
        // web tool addresses and the convention the Go side follows.
        const daemonId = `${agentId}:daemon`
        const method = `daemon_${action}`
        try {
          const resp: RemoteResponse = await hub.call(daemonId, method, {}, { timeoutMs: 30_000 })
          if (!resp.ok) {
            return jsonResult(
              {
                error: `daemon rpc failed: ${resp.error ?? 'unknown error'}`,
                agentId,
                daemon: daemonId,
              },
              true,
            )
          }
          return jsonResult({ agentId, daemon: daemonId, method, result: resp.result ?? null })
        } catch (err) {
          return jsonResult(
            {
              error: err instanceof Error ? err.message : String(err),
              hint: '确认远程 agent 已以 --daemon 方式运行（存在 agentId:daemon 连接）',
            },
            true,
          )
        }
      })
    }

    return () => {
      host.tools.unregister(DAEMON_TOOL)
      // The SSH transport is installed by the desktop bridge plugin into this
      // module; switching the module off must take it away too, or a disabled
      // remote module would keep routing tools.
      remoteToolRouting.install(null)
      hub.dispose()
    }
  },
}
