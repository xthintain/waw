// LLM Provider 抽象：agent 运行时与具体模型解耦。
// 单一职责：定义流式生成接口；工厂按配置选择实现（无 key 用 StubLLM）。
// 决策：LangGraph.js 接入点在 agent-runner 层；此处仅抽象模型调用边界。
import { StubLlm } from './stub-llm'
import { OpenAICompatibleLlm } from './openai-llm'

export interface LlmProvider {
  /** 流式生成：逐 token 产出文本；遵循 AbortSignal 以支持中断。 */
  stream(prompt: string, signal: AbortSignal): AsyncIterable<string>
}

export interface LlmConfig {
  provider: string | undefined
  apiKey: string | undefined
  baseUrl: string | undefined
  model: string
  temperature: number
}

/** 按配置选择 LLM：有 API key 走 OpenAI 兼容；否则用 Stub（保证无密钥可跑主流程）。 */
export function createLlmProvider(cfg: LlmConfig): LlmProvider {
  if (cfg.apiKey) {
    return new OpenAICompatibleLlm(cfg)
  }
  return new StubLlm()
}
