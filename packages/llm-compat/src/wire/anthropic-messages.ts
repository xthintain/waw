import { buildAuthHeaders } from '../auth'
import { prepareMessagesForWire } from '../flatten-tool-history'
import { buildUpstreamUrl } from '../endpoint'
import { INCOMPLETE_TOOL_CALL_REASON } from '../finish'
import { closeTruncatedJson } from './truncated-args'
import { captureSseResponse } from '../debug/sse-capture'
import { httpErrorBodyText, HTTP_ERROR_BODY_BYTES_LIMIT, resolveMaxOutputTokens } from '../limits'
import { applyReasoningToBody, type ReasoningApplyContext } from '../reasoning'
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
import { assertSseBufferLimit, readResponseTextBounded } from './read-bounded'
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
      profile.maxOutputTokens,
    )
    const reasoningCtx = {
      wireFormat: 'anthropic_messages' as const,
      baseUrl: profile.baseUrl,
      model: profile.model,
      presetId: profile.presetId,
      dialect: profile.reasoningDialect as ReasoningApplyContext['dialect'],
      reasoningEnabled: profile.reasoningEnabled,
      reasoningEffortMap: profile.reasoningEffortMap,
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
      const errText = await readResponseTextBounded(res, HTTP_ERROR_BODY_BYTES_LIMIT).catch(
        () => '',
      )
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
      { repairTool: ctx.repairTruncatedToolArgs },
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
  maxOutputTokens?: number,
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
    max_tokens: resolveMaxOutputTokens(maxOutputTokens),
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
  opts: { repairTool?: (toolName: string) => boolean } = {},
): AsyncIterable<LlmStreamItem> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const toolAcc = new Map<number, ToolAcc>()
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
   * A half-received `input_json_delta` must never reach a tool executor. The
   * old parser threw, which failed the whole run over something the model can
   * simply be asked to re-send; the other old behaviour (silently dropping it)
   * made a cut stream look like a model that stopped. So: skip the incomplete
   * call, report it on the finish item, and let the run loop discard what is
   * left of the round and ask again.
   */
  /** The first call a round had to drop, for the retry prompt. */
  let droppedTool: string | undefined

  /**
   * Args for a finished call, or null when the call must be dropped.
   *
   * A payload cut INSIDE a string value may be closed when the caller allows it
   * for this tool (see `truncated-args.ts` for why that is unambiguous, and why
   * it is opt-in per tool). Everything else is a drop.
   */
  const finalizeTool = (a: ToolAcc): { tool: string; args: unknown } | null => {
    if (!a.id || !a.name) return null
    const tool = decodeName(a.name)
    const raw = a.args || '{}'
    try {
      return { tool, args: JSON.parse(raw) }
    } catch {
      if (!opts.repairTool?.(tool)) return null
      const closed = closeTruncatedJson(raw)
      if (!closed) return null
      try {
        return { tool, args: JSON.parse(closed) }
      } catch {
        return null
      }
    }
  }

  const flushToolCalls = function* (): Generator<LlmStreamItem, boolean> {
    let dropped = false
    for (const a of toolAcc.values()) {
      const done = finalizeTool(a)
      if (!done) {
        dropped = true
        if (!droppedTool && a.name) droppedTool = decodeName(a.name)
        continue
      }
      yield {
        type: 'tool_call',
        tool: done.tool,
        args: done.args,
        callId: a.id,
      }
    }
    toolAcc.clear()
    return dropped
  }

  const finishItem = (overrideReason?: string): LlmStreamItem => {
    const reason = overrideReason ?? stopReason
    return {
      type: 'finish',
      end: sawMessageStop ? 'message_stop' : 'eof',
      ...(reason ? { stopReason: reason } : {}),
      ...(droppedTool ? { incompleteTool: droppedTool } : {}),
    }
  }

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
        assertSseBufferLimit(cur.args, 'anthropic tool arguments')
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
      // `stop_reason` is carried on the finish item instead of being turned
      // into an error here: whether a truncated answer is resumed is the run
      // loop's decision (`classifyLlmFinish`), not the wire parser's.
      if (delta?.stop_reason) stopReason = delta.stop_reason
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
      const dropped = yield* flushToolCalls()
      yield finishItem(dropped ? INCOMPLETE_TOOL_CALL_REASON : undefined)
    }
  }

  try {
    for (;;) {
      if (signal.aborted) break
      const { value, done } = await readStreamChunk(reader, signal)
      if (done || signal.aborted) break
      buffer += decoder.decode(value, { stream: true })
      assertSseBufferLimit(buffer, 'anthropic SSE buffer')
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
      const dropped = yield* flushToolCalls()
      yield finishItem(dropped ? INCOMPLETE_TOOL_CALL_REASON : undefined)
    }
    yield* usageItem()
  } catch (err) {
    await reader.cancel().catch(() => undefined)
    throw err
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
