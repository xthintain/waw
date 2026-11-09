import { buildAuthHeaders } from '../auth'
import { prepareMessagesForWire } from '../flatten-tool-history'
import { buildUpstreamUrl } from '../endpoint'
import { captureSseResponse } from '../debug/sse-capture'
import { MAX_OUTPUT_TOKENS, httpErrorBodyText } from '../limits'
import { applyReasoningToBody } from '../reasoning'
import { applySamplingToBody } from '../sampling'
import {
  inferToolChoice,
  prepareStrictOpenAiTools,
  toAnthropicToolChoice,
  type LlmToolChoice,
} from '../tool-choice'
import type {
  LlmMessage,
  LlmOpenAiTool,
  LlmStreamItem,
  LlmUserContent,
  LlmWireAdapter,
  LlmWireContext,
} from '../types'
import { readStreamChunk, releaseReader } from './read-stream'
import { wireToolNameMapFromContext, type WireToolNameMap } from './tool-name'

interface ToolAcc {
  id: string
  name: string
  args: string
}

/** Anthropic Messages API wire（精简 TS 版，借鉴 cc-switch transform.rs 消息映射） */
export class AnthropicMessagesWire implements LlmWireAdapter {
  readonly wireFormat = 'anthropic_messages' as const

  async *stream(ctx: LlmWireContext): AsyncIterable<LlmStreamItem> {
    const { profile, messages, signal, tools } = ctx
    const apiKey = profile.apiKey?.trim() ?? ''

    const url = buildUpstreamUrl(profile.baseUrl, 'anthropic_messages')
    const names = wireToolNameMapFromContext(tools, messages)
    const body = buildAnthropicBody(
      profile.model,
      profile.temperature,
      messages,
      tools,
      ctx.systemPrompt,
      ctx.toolChoice,
      names,
    )
    const reasoningCtx = {
      wireFormat: 'anthropic_messages' as const,
      baseUrl: profile.baseUrl,
      model: profile.model,
      presetId: profile.presetId,
    }
    applyReasoningToBody(reasoningCtx, body, ctx.reasoningEffort)
    applySamplingToBody(reasoningCtx, body, {
      effort: ctx.reasoningEffort,
      temperature: profile.temperature,
    })

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...buildAuthHeaders(profile.authStrategy, apiKey),
      },
      body: JSON.stringify(body),
      signal,
    })
    if (!res.ok || !res.body) {
      const errText = await res.text().catch(() => '')
      throw new Error(
        `Anthropic LLM failed: ${res.status} ${res.statusText}${errText ? ` · ${httpErrorBodyText(errText)}` : ''}`,
      )
    }

    yield* parseAnthropicSse(
      captureSseResponse(
        res.body,
        {
          url,
          wireFormat: 'anthropic_messages',
          model: profile.model,
          presetId: profile.presetId,
          reasoningEffort: ctx.reasoningEffort,
          status: res.status,
        },
        body,
      ),
      signal,
      names.decode,
    )
  }
}

export function buildAnthropicBody(
  model: string,
  _temperature: number,
  messages: LlmMessage[],
  tools?: LlmOpenAiTool[],
  systemPrompt?: string,
  toolChoice?: LlmToolChoice,
  names?: WireToolNameMap,
): Record<string, unknown> {
  const outbound = prepareMessagesForWire(messages)
  const map = names ?? wireToolNameMapFromContext(tools, outbound)
  const anthropicMessages: Array<{ role: string; content: unknown }> = []

  for (const m of outbound) {
    if (m.role === 'user') {
      anthropicMessages.push({ role: 'user', content: toAnthropicUserContent(m.content) })
      continue
    }
    if (m.role === 'assistant') {
      const blocks: unknown[] = []
      if (m.content) blocks.push({ type: 'text', text: m.content })
      for (const tc of m.tool_calls ?? []) {
        blocks.push({
          type: 'tool_use',
          id: tc.id,
          name: map.encode(tc.function.name),
          input: safeParseArgs(tc.function.arguments),
        })
      }
      anthropicMessages.push({
        role: 'assistant',
        content: blocks.length ? blocks : [{ type: 'text', text: '' }],
      })
      continue
    }
    if (m.role === 'tool') {
      if (!m.tool_call_id) {
        throw new Error('anthropic wire: tool message missing tool_call_id')
      }
      const block = {
        type: 'tool_result' as const,
        tool_use_id: m.tool_call_id,
        content: m.content,
      }
      // Anthropic：同一轮多个 tool_result 必须落在同一条 user message 的 content 数组里
      const last = anthropicMessages[anthropicMessages.length - 1]
      if (last && last.role === 'user' && isToolResultOnlyContent(last.content)) {
        ;(last.content as unknown[]).push(block)
      } else {
        anthropicMessages.push({ role: 'user', content: [block] })
      }
    }
  }

  const body: Record<string, unknown> = {
    model,
    max_tokens: MAX_OUTPUT_TOKENS,
    stream: true,
    messages: anthropicMessages,
  }
  if (systemPrompt?.trim()) {
    body.system = systemPrompt.trim()
  }
  if (tools?.length) {
    const prepared = prepareStrictOpenAiTools(tools)
    body.tools = prepared.map((t) => ({
      name: map.encode(t.function.name),
      description: t.function.description,
      input_schema: t.function.parameters,
      strict: true,
    }))
    body.tool_choice = toAnthropicToolChoice(toolChoice ?? inferToolChoice(outbound, prepared))
  }
  return body
}

function toAnthropicUserContent(content: LlmUserContent): unknown {
  if (typeof content === 'string') return content
  return content.map((part) => {
    if (part.type === 'text') return { type: 'text', text: part.text }
    const url = part.image_url.url
    const data = url.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s)
    if (data) {
      return {
        type: 'image',
        source: { type: 'base64', media_type: data[1], data: data[2] },
      }
    }
    return { type: 'image', source: { type: 'url', url } }
  })
}

function isToolResultOnlyContent(content: unknown): content is unknown[] {
  if (!Array.isArray(content) || content.length === 0) return false
  return content.every(
    (c) => typeof c === 'object' && c !== null && (c as { type?: string }).type === 'tool_result',
  )
}

export async function* parseAnthropicSse(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  decodeName: (wire: string) => string = (n) => n,
): AsyncIterable<LlmStreamItem> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const toolAcc = new Map<number, ToolAcc>()
  let truncated = false
  // Anthropic splits accounting across events: `message_start` carries the input
  // side (with cache reads itemized separately — they still occupy the window),
  // `message_delta` carries the cumulative output count.
  let promptTokens: number | undefined
  let completionTokens: number | undefined
  let usageSent = false
  /** The provider's stop reason from `message_delta`, for the ledger. */
  let stopReason: string | undefined
  /** The protocol's own terminator. Absent means the stream was cut. */
  let sawMessageStop = false

  const usageItem = function* (): Generator<LlmStreamItem> {
    if (usageSent || (promptTokens == null && completionTokens == null)) return
    usageSent = true
    yield {
      type: 'usage',
      ...(promptTokens != null ? { promptTokens } : {}),
      ...(completionTokens != null ? { completionTokens } : {}),
    }
  }

  /**
   * Tool calls are only valid once their input JSON is complete.
   *
   * Flushing a half-received `input_json_delta` would execute a tool with made-up
   * arguments — worse than failing — so an incomplete accumulator is surfaced as
   * a truncation error instead of being silently dropped. Dropping was the old
   * behaviour, and it made a cut stream look exactly like a model that stopped.
   */
  const completeTool = (a: ToolAcc): boolean => {
    if (!a.id || !a.name) return false
    try {
      JSON.parse(a.args || '{}')
      return true
    } catch {
      return false
    }
  }

  const flushToolCalls = function* (end: 'message_stop' | 'eof'): Generator<LlmStreamItem> {
    for (const a of toolAcc.values()) {
      if (!completeTool(a)) {
        throw new Error(
          `LLM 流在 ${end === 'eof' ? 'message_stop 前' : 'message_stop 时'}结束时工具调用不完整` +
            `（${a.name || a.id || 'unknown'} 的参数没有收全），本轮不会执行残缺的工具调用`,
        )
      }
      yield {
        type: 'tool_call',
        tool: decodeName(a.name),
        args: safeParseArgs(a.args),
        callId: a.id,
      }
    }
    toolAcc.clear()
  }

  const finishItem = (): LlmStreamItem => ({
    type: 'finish',
    end: sawMessageStop ? 'message_stop' : 'eof',
    ...(stopReason ? { stopReason } : {}),
  })

  /**
   * Parse one complete SSE block.
   *
   * Pulled out of the read loop so the leftover buffer can be parsed at EOF too:
   * a stream whose last event is followed by a single newline (not the usual
   * blank line) left that event unread, so a final `message_stop` — or a provider
   * `error` — vanished while the run reported a quiet EOF.
   */
  const handleBlock = function* (block: string): Generator<LlmStreamItem> {
    const lines = block.split('\n')
    let event = ''
    let data = ''
    for (const line of lines) {
      if (line.startsWith('event:')) event = line.slice(6).trim()
      if (line.startsWith('data:')) data = line.slice(5).trim()
    }
    if (!data) return
    let json: Record<string, unknown>
    try {
      json = JSON.parse(data) as Record<string, unknown>
    } catch {
      // ignore malformed SSE chunk
      return
    }
    // A provider error is an event of its own, not a malformed chunk.
    // Swallowing it made the run end as if the model had stopped talking.
    if (event === 'error' || json.type === 'error') {
      const err = json.error as { message?: string; type?: string } | undefined
      throw new Error(
        `LLM stream error: ${err?.message ?? JSON.stringify(json).slice(0, 200)}` +
          (err?.type ? ` (${err.type})` : ''),
      )
    }
    if (event === 'content_block_delta') {
      const delta = json.delta as {
        type?: string
        text?: string
        thinking?: string
        partial_json?: string
      }
      if (delta?.type === 'text_delta' && delta.text) {
        yield { type: 'text', text: delta.text }
      }
      if (
        (delta?.type === 'thinking_delta' || delta?.type === 'reasoning_delta') &&
        typeof delta.thinking === 'string' &&
        delta.thinking
      ) {
        yield { type: 'thinking', text: delta.thinking }
      }
      if (delta?.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
        const idx = json.index as number
        const cur = toolAcc.get(idx) ?? { id: '', name: '', args: '' }
        cur.args += delta.partial_json
        toolAcc.set(idx, cur)
      }
    }
    if (event === 'content_block_start') {
      const contentBlock = json.content_block as { type?: string; id?: string; name?: string }
      if (contentBlock?.type === 'tool_use') {
        const idx = json.index as number
        toolAcc.set(idx, { id: contentBlock.id ?? '', name: contentBlock.name ?? '', args: '' })
      }
    }
    if (event === 'message_start') {
      const message = json.message as { usage?: Record<string, unknown> } | undefined
      const usage = message?.usage
      if (usage) {
        const num = (v: unknown): number => (typeof v === 'number' && v > 0 ? v : 0)
        // Cached input is billed differently but still fills the window.
        const input =
          num(usage.input_tokens) +
          num(usage.cache_creation_input_tokens) +
          num(usage.cache_read_input_tokens)
        if (input > 0) promptTokens = input
        if (num(usage.output_tokens) > 0) completionTokens = num(usage.output_tokens)
      }
    }
    if (event === 'message_delta') {
      const delta = json.delta as { stop_reason?: string } | undefined
      if (delta?.stop_reason) stopReason = delta.stop_reason
      // The turn ended because the output budget ran out (thinking counts
      // toward it). Surface it: silently finishing makes the agent look
      // like it paused mid-answer.
      if (delta?.stop_reason === 'max_tokens') truncated = true
      const usage = json.usage as Record<string, unknown> | undefined
      if (usage) {
        const out = usage.output_tokens
        if (typeof out === 'number' && out >= 0) completionTokens = out
        const input = usage.input_tokens
        if (typeof input === 'number' && input > 0 && promptTokens == null) {
          promptTokens = input
        }
      }
    }
    if (event === 'message_stop') {
      sawMessageStop = true
      yield* usageItem()
      yield* flushToolCalls('message_stop')
      yield finishItem()
    }
    if (truncated) {
      throw new Error(`模型输出达到 max_tokens 上限（${MAX_OUTPUT_TOKENS}），本轮回答被截断`)
    }
  }

  try {
    for (;;) {
      if (signal.aborted) break
      const { value, done } = await readStreamChunk(reader, signal)
      if (done || signal.aborted) break
      buffer += decoder.decode(value, { stream: true })
      const blocks = buffer.split('\n\n')
      buffer = blocks.pop() ?? ''
      for (const block of blocks) yield* handleBlock(block)
    }
    // The last event may be followed by one newline instead of the usual blank
    // line. Deciding the stream was cut without parsing it dropped exactly the
    // terminal `message_stop` (or provider `error`) we are trying to see.
    if (!signal.aborted && buffer.trim()) {
      yield* handleBlock(buffer)
      buffer = ''
    }
    // A gateway may close the stream without `message_stop`. The counts it did
    // send are still exact, and any tool call whose input JSON arrived in full
    // is usable — so report both instead of dropping them. A half-received call
    // throws above rather than being executed with invented arguments.
    if (!signal.aborted && !sawMessageStop) {
      yield* flushToolCalls('eof')
      yield finishItem()
    }
    yield* usageItem()
  } finally {
    releaseReader(reader)
  }
}

function safeParseArgs(args: string): unknown {
  if (!args) return {}
  try {
    return JSON.parse(args)
  } catch {
    return { _raw: args }
  }
}
