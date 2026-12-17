import { buildAuthHeaders } from '../auth'
import { prepareMessagesForWire } from '../flatten-tool-history'
import { buildUpstreamUrl, WireFormatMismatchError } from '../endpoint'
import { INCOMPLETE_TOOL_CALL_REASON } from '../finish'
import { closeTruncatedJson } from './truncated-args'
import { captureFailedLlmRequest, captureSseResponse } from '../debug/sse-capture'
import { httpErrorBodyText, HTTP_ERROR_BODY_BYTES_LIMIT, validMaxOutputTokens } from '../limits'
import {
  applyReasoningToBody,
  isLocalOrPrivateLlmHost,
  isSelfHostedChatPreset,
  type ReasoningApplyContext,
} from '../reasoning'
import { applySamplingToBody } from '../sampling'
import { inferToolChoice, prepareOpenAiTools, type LlmToolChoice } from '../tool-choice'
import type {
  LlmMessage,
  LlmOpenAiTool,
  LlmReasoningEffort,
  LlmStreamItem,
  LlmWireAdapter,
  LlmWireContext,
} from '../types'
import { readStreamChunk, releaseReader } from './read-stream'
import { assertSseBufferLimit, readResponseTextBounded } from './read-bounded'
import { ReasoningStreamMixer, type ThinkStreamPart } from './think-stream'

/** Any OpenAI Responses-protocol event frame (`response.created`, `response.output_text.delta`, …). */
const RESPONSES_EVENT_RE = /"type"\s*:\s*"response\./

interface ToolCallAcc {
  id: string
  name: string
  args: string
}

/** 组装 OpenAI Chat Completions 请求体；采样由 thinking 开关决定（见 applySamplingToBody） */
export function buildOpenAiChatRequestBody(opts: {
  model: string
  temperature?: number
  /** OpenAI chat messages（含可选 system 前缀） */
  messages: unknown[]
  /** 用于推断 tool_choice 的对话（通常为未加 system 前缀的 LlmMessage[]） */
  inferMessages?: LlmMessage[]
  tools?: LlmOpenAiTool[]
  /** 显式覆盖；不传则按 inferMessages / messages 推断 */
  toolChoice?: LlmToolChoice
  presetId?: string
  baseUrl?: string
  /** 模型上显式配置的推理方言；`auto`/缺省按 host 推断。 */
  reasoningDialect?: string
  reasoningEffort?: LlmReasoningEffort
  maxOutputTokens?: number
  reasoningEnabled?: boolean
  reasoningEffortMap?: Record<string, string>
}): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: opts.model,
    stream: true,
    // The final `usage` frame is the only exact token count the endpoint sends.
    // Without asking for it the context meter can only estimate from characters.
    stream_options: { include_usage: true },
    messages: opts.messages,
  }
  const maxOutputTokens = validMaxOutputTokens(opts.maxOutputTokens)
  if (maxOutputTokens !== undefined) {
    body.max_tokens = maxOutputTokens
  }
  if (opts.tools?.length) {
    const selfHosted =
      isSelfHostedChatPreset(opts.presetId) || isLocalOrPrivateLlmHost(opts.baseUrl)
    const prepared = prepareOpenAiTools(opts.tools, { strict: !selfHosted })
    body.tools = prepared
    const forInfer = opts.inferMessages ?? (opts.messages as LlmMessage[])
    body.tool_choice = opts.toolChoice ?? inferToolChoice(forInfer, prepared)
  }
  const reasoningCtx = {
    wireFormat: 'openai_chat' as const,
    baseUrl: opts.baseUrl,
    model: opts.model,
    presetId: opts.presetId,
    dialect: opts.reasoningDialect as ReasoningApplyContext['dialect'],
    reasoningEnabled: opts.reasoningEnabled,
    reasoningEffortMap: opts.reasoningEffortMap,
  }
  applyReasoningToBody(reasoningCtx, body, opts.reasoningEffort)
  applySamplingToBody(reasoningCtx, body, {
    effort: opts.reasoningEffort,
    temperature: opts.temperature,
  })
  return body
}

export class OpenAiChatWire implements LlmWireAdapter {
  readonly wireFormat = 'openai_chat' as const

  async *stream(ctx: LlmWireContext): AsyncIterable<LlmStreamItem> {
    const { profile, signal, tools } = ctx
    const messages = prepareMessagesForWire(ctx.messages)
    const apiKey = profile.apiKey?.trim() ?? ''

    const url = buildUpstreamUrl(profile.baseUrl, 'openai_chat')
    const systemPrompt = ctx.systemPrompt?.trim() ?? ''
    let apiMessages: unknown[] = messages
    if (systemPrompt) {
      apiMessages = [{ role: 'system', content: systemPrompt }, ...apiMessages]
    }
    const body = buildOpenAiChatRequestBody({
      model: profile.model,
      temperature: profile.temperature,
      messages: apiMessages,
      inferMessages: messages,
      tools,
      toolChoice: ctx.toolChoice,
      presetId: profile.presetId,
      baseUrl: profile.baseUrl,
      reasoningDialect: profile.reasoningDialect,
      reasoningEffort: ctx.reasoningEffort,
      maxOutputTokens: profile.maxOutputTokens,
      reasoningEnabled: profile.reasoningEnabled,
      reasoningEffortMap: profile.reasoningEffortMap,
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
      void captureFailedLlmRequest(
        {
          url,
          wireFormat: 'openai_chat',
          model: profile.model,
          presetId: profile.presetId,
          reasoningEffort: ctx.reasoningEffort,
          status: res.status,
        },
        body,
        errText,
      )
      throw new Error(
        `LLM request failed: ${res.status} ${res.statusText} (${url})${errText ? ` · ${httpErrorBodyText(errText)}` : ''}`,
      )
    }

    yield* parseOpenAiSse(
      captureSseResponse(
        res.body,
        {
          url,
          wireFormat: 'openai_chat',
          model: profile.model,
          presetId: profile.presetId,
          reasoningEffort: ctx.reasoningEffort,
          status: res.status,
        },
        body,
      ),
      signal,
      ctx.streamContent,
      { repairTool: ctx.repairTruncatedToolArgs },
    )
  }
}

/** 解析 OpenAI Chat Completions SSE 流 */
export async function* parseOpenAiSse(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  streamContent = false,
  opts: { repairTool?: (toolName: string) => boolean } = {},
): AsyncIterable<LlmStreamItem> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  const acc = new Map<number, ToolCallAcc>()
  const mixer = new ReasoningStreamMixer(streamContent)
  let buffer = ''
  let sawToolCalls = false
  /** The provider's stop reason, carried on the ledger's `finish` item. */
  let stopReason: string | undefined

  /** The first call a round had to drop, for the retry prompt. */
  let droppedTool: string | undefined

  /** Args for a finished call, or null when it must be dropped (see anthropic). */
  const finalizeTool = (a: ToolCallAcc): { args: unknown } | null => {
    if (!a.id || !a.name) return null
    const raw = a.args || '{}'
    try {
      return { args: JSON.parse(raw) }
    } catch {
      if (!opts.repairTool?.(a.name)) return null
      const closed = closeTruncatedJson(raw)
      if (!closed) return null
      try {
        return { args: JSON.parse(closed) }
      } catch {
        return null
      }
    }
  }

  /**
   * Emit accumulated tool calls, skipping a half-received one.
   *
   * A call whose arguments did not parse must never reach an executor. It is
   * reported on the finish item instead of thrown: the run loop then discards
   * the round's calls and asks the model to re-send them, which is recoverable.
   */
  const emitToolCalls = function* (): Generator<LlmStreamItem, boolean> {
    let dropped = false
    for (const a of acc.values()) {
      const done = finalizeTool(a)
      if (!done) {
        dropped = true
        if (!droppedTool && a.name) droppedTool = a.name
        continue
      }
      yield { type: 'tool_call', tool: a.name, args: done.args, callId: a.id }
    }
    acc.clear()
    return dropped
  }

  const emitParts = function* (
    parts: ThinkStreamPart[],
    contentAs: 'text' | 'thinking' = 'text',
  ): Generator<LlmStreamItem> {
    for (const p of parts) {
      if (p.type === 'thinking') {
        if (p.text) yield { type: 'thinking', text: p.text }
        continue
      }
      if (p.text) yield { type: contentAs, text: p.text }
    }
  }

  const flushPending = function* (as: 'text' | 'thinking'): Generator<LlmStreamItem> {
    yield* emitParts(mixer.finish(), as)
  }

  /** 处理一行 SSE；返回 true 表示已产出终态 finish（调用方应结束）。 */
  const handleLine = function* (line: string): Generator<LlmStreamItem, boolean> {
    const trimmed = line.trim()
    if (!trimmed.startsWith('data:')) return false
    const data = trimmed.slice(5).trim()
    if (data === '[DONE]') {
      yield* flushPending(sawToolCalls ? 'thinking' : 'text')
      const dropped = yield* emitToolCalls()
      const reason = dropped ? INCOMPLETE_TOOL_CALL_REASON : stopReason
      yield {
        type: 'finish',
        end: 'done',
        ...(reason ? { stopReason: reason } : {}),
        ...(droppedTool ? { incompleteTool: droppedTool } : {}),
      }
      return true
    }
    // Protocol guard: a gateway may answer a chat.completions request with
    // the OpenAI *Responses* event protocol (`response.output_text.delta`…).
    // This parser speaks chat.completions only, so it would silently yield
    // nothing and the turn would look like an empty answer. Fail loudly with
    // the fix instead — the raw stream is kept by the SSE debug capture.
    if (RESPONSES_EVENT_RE.test(data)) {
      throw new WireFormatMismatchError(
        'openai_chat',
        'openai_responses',
        `First event: ${data.slice(0, 120)}`,
      )
    }
    const delta = extractOpenAiDelta(data)
    if (delta?.error) {
      throw new Error(`LLM stream error: ${delta.error}`)
    }
    if (delta?.usage) {
      yield { type: 'usage', ...delta.usage }
    }
    if (delta?.finishReason) stopReason = delta.finishReason
    if (delta?.reasoning || delta?.content) {
      yield* emitParts(mixer.push(delta.reasoning, delta.content))
    }
    if (delta?.finishReason === 'tool_calls' || delta?.toolCalls) {
      sawToolCalls = true
    }
    if (delta?.toolCalls) {
      yield* flushPending('thinking')
      for (const tc of delta.toolCalls) {
        const idx = tc.index ?? 0
        const cur = acc.get(idx) ?? { id: '', name: '', args: '' }
        if (tc.id) cur.id = tc.id
        if (tc.function?.name) cur.name += tc.function.name
        if (tc.function?.arguments) {
          cur.args += tc.function.arguments
          assertSseBufferLimit(cur.args, 'openai_chat tool arguments')
        }
        acc.set(idx, cur)
      }
    }
    return false
  }

  try {
    for (;;) {
      if (signal.aborted) break
      const { value, done } = await readStreamChunk(reader, signal)
      if (done || signal.aborted) break
      buffer += decoder.decode(value, { stream: true })
      assertSseBufferLimit(buffer, 'openai_chat SSE buffer')
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        if (yield* handleLine(line)) return
      }
    }
    if (!signal.aborted) {
      // 尾部没有换行的最后一行：不消费会丢掉 [DONE] / finish_reason / 最后一段 tool delta。
      buffer += decoder.decode()
      const remainder = buffer.trim() ? buffer : ''
      buffer = ''
      if (remainder) {
        const tailLines = remainder.split('\n')
        for (const line of tailLines) {
          if (yield* handleLine(line)) return
        }
      }
    }
    yield* flushPending(sawToolCalls ? 'thinking' : 'text')
    if (signal.aborted) return
    const dropped = yield* emitToolCalls()
    const reason = dropped ? INCOMPLETE_TOOL_CALL_REASON : stopReason
    yield {
      type: 'finish',
      end: 'eof',
      ...(reason ? { stopReason: reason } : {}),
      ...(droppedTool ? { incompleteTool: droppedTool } : {}),
    }
  } catch (err) {
    await reader.cancel().catch(() => undefined)
    throw err
  } finally {
    releaseReader(reader)
  }
}

/** Accept both the OpenAI `*_tokens` names and the Responses-style `input/output`. */
function openAiUsage(
  raw: unknown,
): { promptTokens?: number; completionTokens?: number } | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const u = raw as Record<string, unknown>
  const num = (v: unknown): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined
  const promptTokens = num(u.prompt_tokens) ?? num(u.input_tokens)
  const completionTokens = num(u.completion_tokens) ?? num(u.output_tokens)
  if (promptTokens == null && completionTokens == null) return undefined
  return {
    ...(promptTokens != null ? { promptTokens } : {}),
    ...(completionTokens != null ? { completionTokens } : {}),
  }
}

function extractOpenAiDelta(data: string):
  | {
      error?: string
      content?: string
      reasoning?: string
      finishReason?: string
      usage?: { promptTokens?: number; completionTokens?: number }
      toolCalls?: Array<{
        index?: number
        id?: string
        function?: { name?: string; arguments?: string }
      }>
    }
  | undefined {
  try {
    const json = JSON.parse(data) as {
      error?: unknown
      usage?: unknown
      choices?: Array<{
        delta?: {
          content?: unknown
          reasoning_content?: unknown
          reasoning?: unknown
          tool_calls?: Array<{
            index?: number
            id?: string
            function?: { name?: string; arguments?: string }
          }>
        }
        message?: {
          content?: unknown
          reasoning_content?: unknown
          reasoning?: unknown
          tool_calls?: Array<{
            index?: number
            id?: string
            function?: { name?: string; arguments?: string }
          }>
        }
        finish_reason?: string | null
      }>
    }
    const streamError = openaiStreamErrorMessage(json.error)
    if (streamError) return { error: streamError }
    const choice = json.choices?.[0]
    const d = choice?.delta
    const m = choice?.message
    const fromDeltaContent = splitContentField(d?.content)
    const fromMsgContent = splitContentField(m?.content)
    const reasoning =
      reasoningFromUnknown(d?.reasoning_content) ||
      reasoningFromUnknown(d?.reasoning) ||
      fromDeltaContent.reasoning ||
      reasoningFromUnknown(m?.reasoning_content) ||
      reasoningFromUnknown(m?.reasoning) ||
      fromMsgContent.reasoning ||
      undefined
    const content = fromDeltaContent.content || fromMsgContent.content || undefined
    const finishReason =
      typeof choice?.finish_reason === 'string' && choice.finish_reason
        ? choice.finish_reason
        : undefined
    return {
      content: content || undefined,
      reasoning: reasoning || undefined,
      finishReason,
      usage: openAiUsage(json.usage),
      toolCalls: d?.tool_calls ?? m?.tool_calls,
    }
  } catch {
    return undefined
  }
}

function openaiStreamErrorMessage(error: unknown): string | undefined {
  if (error == null) return undefined
  if (typeof error === 'string' && error.trim()) return error.trim()
  if (typeof error !== 'object') return 'server_error'
  const rec = error as { message?: unknown; type?: unknown; code?: unknown }
  const message = typeof rec.message === 'string' ? rec.message.trim() : ''
  const type = typeof rec.type === 'string' ? rec.type : ''
  const code = typeof rec.code === 'string' ? rec.code : ''
  return message || type || code || 'server_error'
}

function reasoningFromUnknown(v: unknown): string | undefined {
  if (typeof v === 'string' && v) return v
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const c = (v as { content?: unknown }).content
    if (typeof c === 'string' && c) return c
  }
  return undefined
}

function splitContentField(v: unknown): { reasoning: string; content: string } {
  if (typeof v === 'string') return { reasoning: '', content: v }
  if (!Array.isArray(v)) return { reasoning: '', content: '' }
  let reasoning = ''
  let content = ''
  for (const part of v) {
    if (!part || typeof part !== 'object') continue
    const p = part as { type?: string; text?: string; thinking?: string }
    const text =
      typeof p.text === 'string' ? p.text : typeof p.thinking === 'string' ? p.thinking : ''
    if (!text) continue
    if (p.type === 'thinking' || p.type === 'reasoning' || p.type === 'thought') reasoning += text
    else content += text
  }
  return { reasoning, content }
}

/** @deprecated 使用 prepareOpenAiTools；保留别名避免外部 import 断裂 */
export function toOpenAiTools(tools: LlmOpenAiTool[] | undefined): LlmOpenAiTool[] | undefined {
  return tools?.length ? prepareOpenAiTools(tools) : tools
}
