// calculator 工具：四则运算。显式分支求值，禁止 eval（安全）。
import type { CallToolResult, ToolDefinition } from '@desktop/shared-types'
import type { ToolHandler } from '@desktop/shared/tools/tool-registry'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('calculator', 'tool', 'basic')

export const calculatorTool: ToolDefinition = {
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
}

export const calculatorHandler: ToolHandler = async (args, ctx): Promise<CallToolResult> => {
  log.info(
    { requestId: ctx.requestId, event: 'calculator.start', op: args.op, a: args.a, b: args.b },
    'misc::calc start',
  )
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
      if (b === 0) {
        return { content: [{ type: 'text', text: 'division by zero' }], isError: true }
      }
      r = a / b
      break
    default:
      return { content: [{ type: 'text', text: `unknown op: ${op}` }], isError: true }
  }
  return { content: [{ type: 'text', text: String(r) }] }
}
