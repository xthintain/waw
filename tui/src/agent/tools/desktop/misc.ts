import type { ToolRegistry } from '../../tool-registry.js'
import { textResult } from '../_result.js'
import { registerEchoTool } from '../echo.js'
import { registerAskHumanTool } from '../ask-human.js'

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
      usage:
        '需要「现在」当基准做时间戳或相对时间计算时取一次；返回 UTC，换算本地时间得自己处理时区。',
      source: 'builtin',
      category: 'misc',
    },
    async () => textResult(new Date().toISOString()),
  )
}
