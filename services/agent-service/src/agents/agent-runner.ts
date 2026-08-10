// Agent 运行器：单节点"图"（LangGraph.js 接入点在此层替换）。
// 把 LLMProvider 的 token 流转换为 AgentStreamEvent 流，支持中断。
// 单一职责：编排流式事件，不含 WS / 存储细节。
import { Inject, Injectable } from '@nestjs/common'
import { randomUUID } from 'node:crypto'
import type { AgentStreamEvent } from '@waw/shared-types'
import type { LlmProvider } from '../business/llm-provider'

export interface RunParams {
  input: string
  requestId?: string
  signal: AbortSignal
}

@Injectable()
export class AgentRunner {
  constructor(@Inject('LlmProvider') private readonly llm: LlmProvider) {}

  /** 运行 agent，产出 token → done（或 error）事件流。中断时静默结束。 */
  async *run(params: RunParams): AsyncIterable<AgentStreamEvent> {
    const requestId = params.requestId ?? randomUUID()
    const { signal } = params
    try {
      for await (const tok of this.llm.stream(params.input, signal)) {
        if (signal.aborted) {
          return
        }
        yield { type: 'token', text: tok, requestId }
      }
      if (!signal.aborted) {
        yield { type: 'done', requestId }
      }
    } catch (err) {
      if (signal.aborted) {
        return // 中断引发的 abort 错误视为正常结束
      }
      yield {
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
        requestId,
      }
    }
  }
}
