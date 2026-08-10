// StubLLM：无 LLM_API_KEY 时的默认实现。把一条 canned 回复切成 token 流，
// 保证主流程在无密钥环境下可跑通。遵循 AbortSignal 支持中断。
import type { LlmProvider } from './llm-provider'

export class StubLlm implements LlmProvider {
  async *stream(prompt: string, signal: AbortSignal): AsyncIterable<string> {
    const reply = buildReply(prompt)
    // 按空格切分模拟 token 流；每 token 间让出事件循环，便于中断及时生效
    for (const tok of reply.split(' ')) {
      if (signal.aborted) {
        return
      }
      yield `${tok} `
      // 让出控制权，不阻塞事件循环
      await new Promise((resolve) => setImmediate(resolve))
    }
  }
}

function buildReply(prompt: string): string {
  // 明确告知是 stub 输出，避免误以为是真实模型
  return `[stub-llm] 已收到输入（${prompt.length} 字符）：${prompt.slice(0, 40)}${prompt.length > 40 ? '…' : ''}。配置 LLM_API_KEY 后将切换为真实模型。`
}
