// 复制自 agent-service@8cce5c34 business/stub-llm.ts（fork，剪除面无）。
// StubLLM：无 apiKey 时的默认实现（演示模式）。
// 返回 LlmStreamItem（text | tool_call）；若传入含 echo 的 tools，模拟 LLM 决定调用 echo，
// 让无密钥环境也能演示完整工具循环（tool_call → 执行 → tool_result → 回喂 → done）。
// 遵循 AbortSignal 支持中断。
import { randomUUID } from 'node:crypto'
import type { LlmMessage, LlmProvider, LlmStreamItem } from './llm.js'
import { llmUserText } from './llm.js'
import { WAW_TURN_END_JSON } from '@waw/shared-types'
import type { OpenAiTool } from './tools/registry.js'
import { layerLogger } from '../logging/index.js'

const log = layerLogger('stub-llm', 'llm', 'basic')

export class StubLlm implements LlmProvider {
  async *stream(
    messages: LlmMessage[],
    signal: AbortSignal,
    tools?: OpenAiTool[],
    _options?: import('./llm.js').LlmStreamOptions,
  ): AsyncIterable<LlmStreamItem> {
    const prompt = extractUserText(messages)
    // 仅第一轮（messages 无 tool 结果回喂）且工具含 echo 时模拟一次工具调用决定；
    // 第一轮仅产 tool_call（return），等 runner 执行工具回喂后，第二轮再产文本，避免无限循环。
    const hasToolResult = messages.some((m) => m.role === 'tool')
    log.info(
      {
        event: 'llm.stub.used',
        hasToolResult,
        toolCount: tools?.length ?? 0,
        promptLen: prompt.length,
      },
      'stub LLM used (no apiKey or forced stub)',
    )
    if (!hasToolResult && tools && tools.some((t) => t.function.name === 'misc::echo')) {
      if (signal.aborted) {
        return
      }
      yield { type: 'tool_call', tool: 'misc::echo', args: { text: prompt }, callId: randomUUID() }
      return
    }
    const reply = `${buildReply(prompt)}\n${WAW_TURN_END_JSON}`
    const slow = prompt.includes('__SLOW__')
    for (const tok of reply.split(' ')) {
      if (signal.aborted) {
        return
      }
      yield { type: 'text', text: `${tok} ` }
      await new Promise((resolve) => (slow ? setTimeout(resolve, 200) : setImmediate(resolve)))
    }
  }
}

function extractUserText(messages: LlmMessage[]): string {
  const lastUser = [...messages].reverse().find((m) => m.role === 'user')
  return lastUser ? llmUserText(lastUser.content) : ''
}

function buildReply(prompt: string): string {
  const clipped = prompt.slice(0, 40)
  return `[stub-llm] received input (${prompt.length} chars): ${clipped}${prompt.length > 40 ? '…' : ''}. Configure apiKey (~/.waw/tui/config.json or WAW_LLM_API_KEY) to switch to a real model.`
}
