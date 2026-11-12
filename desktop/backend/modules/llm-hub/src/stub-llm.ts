// StubLLM：无 LLM_API_KEY 时的默认实现。
// P3：返回 LlmStreamItem（text | tool_call）；若传入含 echo 的 tools，模拟 LLM 决定调用 echo，
// 让无密钥环境也能演示完整工具循环（tool_call → 执行 → tool_result → 回喂 → done）。
// 遵循 AbortSignal 支持中断。
import { randomUUID } from 'node:crypto'
import type { LlmMessage, LlmProvider, LlmStreamItem } from './llm-provider'
import { llmUserText } from './llm-provider'
import type { OpenAiTool } from '@desktop/shared/tools/tool-registry'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('stub-llm', 'llm', 'basic')

export class StubLlm implements LlmProvider {
  async *stream(
    messages: LlmMessage[],
    signal: AbortSignal,
    tools?: OpenAiTool[],
    _options?: import('./llm-provider').LlmStreamOptions,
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
      'stub LLM used (no LLM_API_KEY or forced stub)',
    )
    if (!hasToolResult && tools && tools.some((t) => t.function.name === 'misc::echo')) {
      if (signal.aborted) {
        return
      }
      yield { type: 'tool_call', tool: 'misc::echo', args: { text: prompt }, callId: randomUUID() }
      yield { type: 'finish', end: 'done', stopReason: 'tool_calls' }
      return
    }
    const reply = buildReply(prompt)
    const slow = prompt.includes('__SLOW__')
    for (const tok of reply.split(' ')) {
      if (signal.aborted) {
        return
      }
      yield { type: 'text', text: `${tok} ` }
      await new Promise((resolve) => (slow ? setTimeout(resolve, 200) : setImmediate(resolve)))
    }
    // 每个真实 provider 都会以协议终止符结束流；stub 也必须如此，否则 runner
    // 会把「流被截断」当成未完成的一轮。
    yield { type: 'finish', end: 'done', stopReason: 'stop' }
  }
}

function extractUserText(messages: LlmMessage[]): string {
  const lastUser = [...messages].reverse().find((m) => m.role === 'user')
  return lastUser ? llmUserText(lastUser.content) : ''
}

function buildReply(prompt: string): string {
  return `[stub-llm] 已收到输入（${prompt.length} 字符）：${prompt.slice(0, 40)}${prompt.length > 40 ? '…' : ''}。配置 LLM_API_KEY 后将切换为真实模型。`
}
