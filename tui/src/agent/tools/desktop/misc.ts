import type { ToolRegistry } from '../../tool-registry.js'
import { jsonResult, textResult } from '../_result.js'
import { registerEchoTool } from '../echo.js'
import { registerAskHumanTool } from '../ask-human.js'

export function registerDesktopMiscTools(registry: ToolRegistry): void {
  registerEchoTool(registry)
  registerAskHumanTool(registry)

  registry.upsert(
    {
      name: 'misc::calc',
      description: '计算简单算术表达式（+ - * / ()）。',
      inputSchema: {
        type: 'object',
        properties: { expression: { type: 'string' } },
        required: ['expression'],
      },
      source: 'builtin',
      category: 'misc',
    },
    async (args) => {
      const expr = String(args.expression ?? '').trim()
      if (!expr) return textResult('expression required', true)
      if (!/^[\d\s.+\-*/()]+$/.test(expr)) return textResult('unsupported characters', true)
      try {
        const value = Function(`"use strict"; return (${expr})`)() as unknown
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          return textResult('not a finite number', true)
        }
        return jsonResult({ expression: expr, value })
      } catch (err) {
        return textResult(err instanceof Error ? err.message : String(err), true)
      }
    },
  )

  registry.upsert(
    {
      name: 'misc::now',
      description: '返回当前时间（ISO / unix ms）。',
      inputSchema: { type: 'object', properties: {} },
      source: 'builtin',
      category: 'misc',
    },
    async () => {
      const d = new Date()
      return jsonResult({ iso: d.toISOString(), ms: d.getTime() })
    },
  )

  registry.upsert(
    {
      name: 'misc::remote_agent_daemon',
      description: '远端 agent daemon 控制（desktop 模式不支持完整控制面）。',
      inputSchema: { type: 'object', properties: { action: { type: 'string' } } },
      source: 'builtin',
      category: 'misc',
    },
    async () =>
      textResult(
        'misc::remote_agent_daemon 在 desktop 模式未接线（无 RemoteAgentHub）。请用本机 shell::exec / fs::*。',
        true,
      ),
  )
}
