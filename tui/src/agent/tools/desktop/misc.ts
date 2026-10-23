import type { ToolRegistry } from '../../tool-registry.js'
import { jsonResult, textResult } from '../_result.js'
import { registerEchoTool } from '../echo.js'
import { registerAskHumanTool } from '../ask-human.js'

const REMOTE_DAEMON_ACTIONS = ['status', 'stop', 'start', 'restart'] as const

export function registerDesktopMiscTools(registry: ToolRegistry): void {
  registerEchoTool(registry)
  registerAskHumanTool(registry)

  // Contract copied verbatim from services/agent-service calculator.tool.ts:
  // two operands + an explicit op, never eval.
  registry.upsert(
    {
      name: 'misc::calc',
      description: '两个数的四则运算：a op b，op 取 add/sub/mul/div',
      inputSchema: {
        type: 'object',
        properties: {
          a: { type: 'number', description: '左操作数' },
          op: { type: 'string', enum: ['add', 'sub', 'mul', 'div'], description: '运算类型' },
          b: { type: 'number', description: '右操作数' },
        },
        required: ['a', 'op', 'b'],
      },
      usage: '两个数四则运算（add/sub/mul/div）。用于精确计算，不要在正文手算。',
      source: 'builtin',
      category: 'misc',
    },
    async (args) => {
      const a = Number(args.a)
      const b = Number(args.b)
      const op = String(args.op)
      let r: number
      switch (op) {
        case 'add':
          r = a + b
          break
        case 'sub':
          r = a - b
          break
        case 'mul':
          r = a * b
          break
        case 'div':
          if (b === 0) return textResult('division by zero', true)
          r = a / b
          break
        default:
          return textResult(`unknown op: ${op}`, true)
      }
      return textResult(String(r))
    },
  )

  registry.upsert(
    {
      name: 'misc::now',
      description: '返回当前 UTC 时间，ISO 8601 格式',
      inputSchema: { type: 'object', properties: {} },
      usage: '返回当前 UTC 时间（ISO 8601）。',
      source: 'builtin',
      category: 'misc',
    },
    async () => textResult(new Date().toISOString()),
  )

  // Desktop has no control plane (RemoteAgentHub), so the action cannot be
  // executed here. Keep the exact web contract so a model trained on web never
  // emits an invalid call; report the missing dependency in structured form.
  registry.upsert(
    {
      name: 'misc::remote_agent_daemon',
      description:
        '控制远程 Go agent 的守护进程：可 stop 其 worker（保留 daemon 常驻）、start/restart 重启 worker、status 查询，按 agentId 指定目标。',
      inputSchema: {
        type: 'object',
        properties: {
          agentId: { type: 'string', description: '目标远程 agent id（如 pod-a）' },
          action: {
            type: 'string',
            enum: [...REMOTE_DAEMON_ACTIONS],
            description:
              'status=查询; stop=关闭worker(留daemon); start=经daemon拉起worker; restart=重启worker',
          },
        },
        required: ['agentId', 'action'],
      },
      usage: '控制远程 Go agent 的守护进程：status/stop/start/restart，按 agentId 指定目标。',
      source: 'builtin',
      category: 'misc',
    },
    async (args) => {
      const agentId = String(args.agentId ?? '').trim()
      const action = String(args.action ?? '').trim()
      if (!agentId) return jsonResult({ error: 'agentId required' }, true)
      if (!(REMOTE_DAEMON_ACTIONS as readonly string[]).includes(action)) {
        return jsonResult(
          { error: `action must be one of ${REMOTE_DAEMON_ACTIONS.join(', ')}` },
          true,
        )
      }
      return jsonResult(
        {
          error: 'remote agent control plane is unavailable in desktop mode',
          agentId,
          action,
          hint: 'desktop 宿主不带 RemoteAgentHub；请在 web 端控制远程 daemon，或直接在本机使用 shell::exec / fs::*。',
        },
        true,
      )
    },
  )
}
