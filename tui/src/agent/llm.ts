// agent/llm.ts — build the LlmProvider from AppConfig over @waw/llm-compat.
import {
  streamWithProfile,
  type LlmMessage,
  type LlmOpenAiTool,
  type LlmProviderProfile,
  type LlmStreamItem,
} from '@waw/llm-compat'
import type { AppConfig } from '../config/index.js'
import { createStubLlm } from './stub-llm.js'

export interface LlmStreamOptions {
  reasoningEffort?: AppConfig['llm']['reasoningEffort']
  temperature?: number
  systemPrompt?: string
}

export interface LlmProvider {
  stream(
    messages: LlmMessage[],
    signal: AbortSignal,
    tools?: LlmOpenAiTool[],
    opts?: LlmStreamOptions,
  ): AsyncIterable<LlmStreamItem>
}

function profileFrom(cfg: AppConfig): LlmProviderProfile {
  return {
    id: 'tui',
    name: 'tui',
    baseUrl: cfg.llm.baseUrl ?? '',
    apiKey: cfg.llm.apiKey,
    model: cfg.llm.model,
    wireFormat: cfg.llm.wireFormat,
    authStrategy: 'bearer',
    temperature: cfg.llm.temperature,
    createdAt: '',
    updatedAt: '',
  }
}

/** Resolve the real provider; fall back to the stub when no apiKey. */
export function resolveLlm(cfg: AppConfig): LlmProvider {
  if (cfg.stub || !cfg.llm.apiKey) return createStubLlm()
  const profile = profileFrom(cfg)
  const reasoningEffort = cfg.llm.reasoningEffort
  return {
    async *stream(messages, signal, tools, opts) {
      yield* streamWithProfile({
        profile,
        messages,
        signal,
        tools,
        reasoningEffort: opts?.reasoningEffort ?? reasoningEffort,
        systemPrompt: opts?.systemPrompt,
        // 正文逐 chunk 直播（llm-compat 默认挂起到回合结束，那是给 agent-service
        // 隐藏工具轮规划句用的）；TUI 需要实时滚动。
        streamContent: true,
      })
    },
  }
}
