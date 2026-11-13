// 内置工具：控制远程 Go agent 的守护进程（daemon）。
// - 关闭/重启远程 agent 的 worker 子进程，保留 daemon 常驻。
// - 命令经控制面 RemoteAgentHub 转发到目标 agent 的 daemon（agentId:daemon 连接）。
import type { CallToolResult, ToolDefinition } from '@desktop/shared-types'
import type { ToolHandler, ToolRegistry } from '@desktop/shared/tools/tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from '@desktop/shared/tools/builtin-ids'
import type { RemoteAgentHub } from '@desktop/remote/remote-agent-hub'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('remote-agent-daemon', 'tool', 'basic')

function textResult(data: unknown, isError = false): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
    ...(isError ? { isError: true } : {}),
  }
}

const ACTIONS = ['status', 'stop', 'start', 'restart'] as const

export const remoteAgentDaemonTool: ToolDefinition = {
  name: 'misc::remote_agent_daemon',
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
}

export function createRemoteAgentDaemonHandler(hub: RemoteAgentHub): ToolHandler {
  return async (args, ctx): Promise<CallToolResult> => {
    const requestId = ctx.requestId
    const agentId = String(args.agentId ?? '').trim()
    const action = String(args.action ?? '').trim() as (typeof ACTIONS)[number]
    log.info(
      {
        requestId,
        event: 'remote_agent_daemon.start',
        agentId: agentId || undefined,
        action: action || undefined,
      },
      'misc::remote_agent_daemon start',
    )
    const t0 = Date.now()
    if (!agentId) return textResult({ error: 'agentId required' }, true)
    if (!ACTIONS.includes(action)) {
      log.warn(
        {
          requestId,
          event: 'remote_agent_daemon.failed',
          ms: Date.now() - t0,
          agentId,
          action: action || undefined,
          reason: 'invalid action',
        },
        'misc::remote_agent_daemon invalid action',
      )
      return textResult({ error: `action must be one of ${ACTIONS.join(', ')}` }, true)
    }
    // daemon 连接的 agentId 约定为 `<agentId>:daemon`
    const daemonId = `${agentId}:daemon`
    const method = `daemon_${action}`
    try {
      const resp = await hub.call(daemonId, method, {}, { timeoutMs: 30_000 })
      if (!resp.ok) {
        log.warn(
          {
            requestId,
            event: 'remote_agent_daemon.failed',
            ms: Date.now() - t0,
            agentId,
            method,
            reason: resp.error ?? 'unknown',
          },
          'misc::remote_agent_daemon rpc failed',
        )
        return textResult({ error: `daemon rpc failed: ${resp.error ?? 'unknown error'}` }, true)
      }
      log.info(
        { requestId, event: 'remote_agent_daemon.done', ms: Date.now() - t0, agentId, method },
        'misc::remote_agent_daemon done',
      )
      return textResult({
        agentId,
        daemon: daemonId,
        method,
        result: resp.result ?? null,
      })
    } catch (err) {
      log.error(
        {
          requestId,
          event: 'remote_agent_daemon.failed',
          ms: Date.now() - t0,
          agentId,
          method,
          err: err instanceof Error ? err.message : String(err),
        },
        'misc::remote_agent_daemon failed',
      )
      return textResult(
        {
          error: err instanceof Error ? err.message : String(err),
          hint: '确认远程 agent 已以 --daemon 方式运行（存在 agentId:daemon 连接）',
        },
        true,
      )
    }
  }
}

export function registerRemoteAgentDaemonTool(registry: ToolRegistry, hub: RemoteAgentHub): void {
  registry.register(
    {
      ...remoteAgentDaemonTool,
      pluginId: BUILTIN_PLUGIN_ID,
      pluginName: BUILTIN_PLUGIN_NAME,
      source: 'builtin',
    },
    createRemoteAgentDaemonHandler(hub),
  )
}
