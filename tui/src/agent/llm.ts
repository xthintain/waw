// agent/llm.ts — build the LlmProvider from AppConfig over @waw/llm-compat.
import {
  inferAuthStrategy,
  inferWireFormatFromBaseUrl,
  streamWithProfile,
  wireForModel,
  WireFormatMismatchError,
  type LlmMessage,
  type LlmOpenAiTool,
  type LlmProviderProfile,
  type LlmStreamItem,
  type LlmWireFormat,
} from '@waw/llm-compat'
import type { AppConfig } from '../config/index.js'
import { createUnconfiguredLlm } from './llm-unconfigured.js'
import { repairableTruncatedToolArgs } from './tools/repair-policy.js'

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
  /** Wire protocol actually in use (may differ from config after auto-adapting). */
  wireFormat?(): LlmWireFormat
}

/**
 * Resolve the wire protocol the way the agent-service LLM hub does
 * (`normalizeStoredProvider`): infer from the base URL — an `/anthropic` endpoint
 * is Anthropic whatever the config says — then trust an explicit value. Auth is
 * derived from the resolved protocol instead of being pinned to `bearer`.
 */
export function resolveWireFormat(cfg: AppConfig): LlmWireFormat {
  return wireForModel(
    cfg.llm.model,
    inferWireFormatFromBaseUrl(cfg.llm.baseUrl ?? '', cfg.llm.wireFormat),
  )
}

/** The protocol to try when the resolved one turns out to be wrong. */
const COUNTERPART: Partial<Record<LlmWireFormat, LlmWireFormat>> = {
  openai_chat: 'openai_responses',
  openai_responses: 'openai_chat',
}

function profileFrom(cfg: AppConfig, wireFormat: LlmWireFormat): LlmProviderProfile {
  const baseUrl = cfg.llm.baseUrl ?? ''
  return {
    id: 'tui',
    name: 'tui',
    baseUrl,
    apiKey: cfg.llm.apiKey,
    model: cfg.llm.model,
    wireFormat,
    ...(cfg.llm.reasoningDialect ? { reasoningDialect: cfg.llm.reasoningDialect } : {}),
    authStrategy: inferAuthStrategy({ wireFormat, baseUrl }),
    temperature: cfg.llm.temperature,
    createdAt: '',
    updatedAt: '',
  }
}

/** Injection seam for tests; production uses llm-compat's real streamer. */
export interface LlmDeps {
  stream?: typeof streamWithProfile
}

/**
 * Resolve the real provider. A session with no API key resolves to one that
 * fails its first request with a configuration message (see
 * `./llm-unconfigured.ts`) — there is no demo model behind it, and the decision
 * is read from `cfg.llm.apiKey` HERE rather than cached on the config, so a key
 * added through the settings panel takes effect on the next run.
 * `liveEffort` lets the app switch reasoning effort at runtime (ctrl+r /
 * `/reasoning`): the value is read per call instead of snapshotting config.
 *
 * The endpoint may speak a different protocol than the resolved one — some
 * gateways answer a chat.completions request with OpenAI Responses events, which
 * used to arrive as a silent EMPTY answer (the transcript was there, the parser
 * just could not read it). On that mismatch we retry once with the counterpart
 * protocol and remember it for the rest of the session, so the TUI adapts to the
 * endpoint instead of requiring a config edit.
 */
export function resolveLlm(
  cfg: AppConfig,
  liveEffort?: () => AppConfig['llm']['reasoningEffort'],
  deps: LlmDeps = {},
): LlmProvider {
  if (!cfg.llm.apiKey) return createUnconfiguredLlm(cfg.llm.model)
  const stream = deps.stream ?? streamWithProfile
  let active: LlmWireFormat = resolveWireFormat(cfg)

  return {
    wireFormat: () => active,
    async *stream(messages, signal, tools, opts) {
      let switched = false
      for (;;) {
        let produced = 0
        try {
          for await (const item of stream({
            profile: profileFrom(cfg, active),
            messages,
            signal,
            tools,
            reasoningEffort: opts?.reasoningEffort ?? liveEffort?.() ?? cfg.llm.reasoningEffort,
            systemPrompt: opts?.systemPrompt,
            // 正文逐 chunk 直播（llm-compat 默认挂起到回合结束，那是给 agent-service
            // 隐藏工具轮规划句用的）；TUI 需要实时滚动。
            streamContent: true,
            // A tool call cut inside a string may be closed for PLAN metadata
            // only; everything with side effects keeps the drop-and-retry path.
            repairTruncatedToolArgs: repairableTruncatedToolArgs,
          })) {
            produced += 1
            yield item
          }
          return
        } catch (err) {
          const alt = COUNTERPART[active]
          // Only before anything was emitted: a mid-stream failure has already
          // produced visible output, so retrying would duplicate it.
          if (!switched && produced === 0 && alt && err instanceof WireFormatMismatchError) {
            switched = true
            active = alt
            continue
          }
          throw err
        }
      }
    },
  }
}
