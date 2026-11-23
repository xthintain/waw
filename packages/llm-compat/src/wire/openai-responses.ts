import { buildAuthHeaders } from '../auth'
import { buildUpstreamUrl } from '../endpoint'
import { INCOMPLETE_TOOL_CALL_REASON } from '../finish'
import { captureSseResponse } from '../debug/sse-capture'
import { httpErrorBodyText } from '../limits'
import { applyReasoningToBody, type ReasoningApplyContext } from '../reasoning'
import { applySamplingToBody } from '../sampling'
import type { LlmStreamItem, LlmWireAdapter, LlmWireContext } from '../types'
import { buildResponsesBody } from './responses-request'
import { readStreamChunk, releaseReader } from './read-stream'
import { wireToolNameMapFromContext } from './tool-name'

interface ToolCallAcc {
  callId: string
  name: string
  args: string
}

/** OpenAI Responses API wire（借鉴 cc-switch streaming_responses.rs） */
export class OpenAiResponsesWire implements LlmWireAdapter {
  readonly wireFormat = 'openai_responses' as const

  async *stream(ctx: LlmWireContext): AsyncIterable<LlmStreamItem> {
    const { profile, messages, signal, tools } = ctx
    const apiKey = profile.apiKey?.trim() ?? ''

    const url = buildUpstreamUrl(profile.baseUrl, 'openai_responses')
    const names = wireToolNameMapFromContext(tools, messages)
    const body = buildResponsesBody(
      profile.model,
      profile.temperature,
      messages,
      tools,
      ctx.toolChoice,
      ctx.systemPrompt,
      names,
    )
    const reasoningCtx = {
      wireFormat: 'openai_responses' as const,
      baseUrl: profile.baseUrl,
      model: profile.model,
      presetId: profile.presetId,
      dialect: profile.reasoningDialect as ReasoningApplyContext['dialect'],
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
        `Responses LLM failed: ${res.status} ${res.statusText}${errText ? ` · ${httpErrorBodyText(errText)}` : ''}`,
      )
    }

    yield* parseResponsesSse(
      captureSseResponse(
        res.body,
        {
          url,
          wireFormat: 'openai_responses',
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

export async function* parseResponsesSse(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  decodeName: (wire: string) => string = (n) => n,
): AsyncIterable<LlmStreamItem> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const tools = new Map<string, ToolCallAcc>()
  const emitted = new Set<string>()
  let streamedText = false
  let streamedThinking = false
  /** Set when `response.incomplete` says why the response was cut. */
  let incompleteReason: string | undefined
  /** The provider's own status / incomplete reason, for the ledger's `finish` item. */
  let stopReason: string | undefined
  /** The protocol's own completion event, for the ledger's `finish` item. */
  let sawTerminal = false

  const emitTool = function* (acc: ToolCallAcc): Generator<LlmStreamItem> {
    if (!acc.callId || !acc.name || emitted.has(acc.callId)) return
    emitted.add(acc.callId)
    yield {
      type: 'tool_call',
      tool: decodeName(acc.name),
      args: safeParseArgs(acc.args),
      callId: acc.callId,
    }
  }

  const handleJson = function* (
    json: Record<string, unknown>,
    event: string,
  ): Generator<LlmStreamItem> {
    const type = (json.type as string | undefined) ?? event

    // Terminal events carry the request's real token accounting.
    if (
      type === 'response.completed' ||
      type === 'response.done' ||
      type === 'response.incomplete'
    ) {
      const usage = responsesUsage(json)
      if (usage) yield { type: 'usage', ...usage }
    }

    // vLLM / OpenAI Responses：只有 *.delta 是增量；*.done / completed 是整段快照，不能再拼进正文。
    if (type === 'response.output_text.delta') {
      const delta = json.delta
      if (typeof delta === 'string' && delta) {
        streamedText = true
        yield { type: 'text', text: delta }
      }
      return
    }

    if (type === 'response.output_text.done') {
      const text = json.text
      if (!streamedText && typeof text === 'string' && text) {
        streamedText = true
        yield { type: 'text', text }
      }
      return
    }

    if (
      type === 'response.reasoning_summary_text.delta' ||
      type === 'response.reasoning_text.delta'
    ) {
      const delta = json.delta
      if (typeof delta === 'string' && delta) {
        streamedThinking = true
        yield { type: 'thinking', text: delta }
      }
      return
    }

    if (
      type === 'response.reasoning_summary_text.done' ||
      type === 'response.reasoning_text.done'
    ) {
      const text =
        typeof json.text === 'string' ? json.text : typeof json.delta === 'string' ? json.delta : ''
      if (!streamedThinking && text) {
        streamedThinking = true
        yield { type: 'thinking', text }
      }
      return
    }

    if (type === 'response.output_item.added') {
      const item = json.item as Record<string, unknown> | undefined
      if (item?.type === 'function_call') {
        const callId = String(item.call_id ?? item.id ?? '')
        const name = String(item.name ?? '')
        const key = callId || String(item.id ?? '')
        if (key) {
          tools.set(key, {
            callId: callId || key,
            name,
            args: typeof item.arguments === 'string' ? item.arguments : '',
          })
        }
      }
      return
    }

    if (type === 'response.function_call_arguments.delta') {
      const key = String(json.item_id ?? json.call_id ?? '')
      const cur = tools.get(key) ?? {
        callId: String(json.call_id ?? key),
        name: String(json.name ?? ''),
        args: '',
      }
      if (typeof json.delta === 'string') cur.args += json.delta
      if (json.name && !cur.name) cur.name = String(json.name)
      if (json.call_id && !cur.callId) cur.callId = String(json.call_id)
      tools.set(key || cur.callId, cur)
      return
    }

    if (type === 'response.function_call_arguments.done') {
      const key = String(json.item_id ?? json.call_id ?? '')
      const cur = tools.get(key)
      if (cur) {
        if (typeof json.arguments === 'string' && json.arguments) {
          cur.args = json.arguments
        }
        yield* emitTool(cur)
      }
      return
    }

    if (type === 'response.incomplete') {
      // The protocol did terminate — it just says the answer was cut. Carrying
      // the reason on the finish item lets the run loop decide whether to
      // resume; throwing here made a resumable truncation look like a failure.
      const response = (json.response ?? json) as Record<string, unknown>
      const details = (response.incomplete_details ?? json.incomplete_details) as
        { reason?: string } | undefined
      const reason = details?.reason ?? 'incomplete'
      incompleteReason = reason === 'max_output_tokens' ? 'max_tokens' : reason
      sawTerminal = true
      return
    }

    if (type === 'response.completed' || type === 'response.done') {
      sawTerminal = true
      const response = json.response as Record<string, unknown> | undefined
      // Some gateways report an incomplete response only here (`status:
      // "incomplete"` + `incomplete_details`), never emitting `response.incomplete`.
      const status =
        typeof response?.status === 'string'
          ? response.status
          : typeof json.status === 'string'
            ? json.status
            : undefined
      const details = (response?.incomplete_details ?? json.incomplete_details) as
        { reason?: string } | undefined
      if (status === 'incomplete') {
        const reason = details?.reason ?? 'incomplete'
        incompleteReason = reason === 'max_output_tokens' ? 'max_tokens' : reason
      } else if (status && status !== 'completed') {
        stopReason = status
      }
      const output = (response?.output ?? json.output) as unknown[] | undefined
      if (!Array.isArray(output)) return
      for (const item of output) {
        const row = item as Record<string, unknown>
        if (row.type === 'function_call') {
          const callId = String(row.call_id ?? row.id ?? '')
          const acc: ToolCallAcc = {
            callId,
            name: String(row.name ?? ''),
            args:
              typeof row.arguments === 'string'
                ? row.arguments
                : JSON.stringify(row.arguments ?? {}),
          }
          yield* emitTool(acc)
        }
        if (row.type === 'message' && !streamedText) {
          const content = row.content as unknown[] | undefined
          for (const part of content ?? []) {
            const p = part as Record<string, unknown>
            if (p.type === 'output_text' && typeof p.text === 'string' && p.text) {
              yield { type: 'text', text: p.text }
            }
          }
        }
      }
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

      for (const block of blocks) {
        const { event, data } = parseSseBlock(block)
        if (!data) continue
        try {
          yield* handleJson(JSON.parse(data) as Record<string, unknown>, event)
        } catch {
          continue
        }
      }
    }

    if (signal.aborted) return
    if (buffer.trim()) {
      const { event, data } = parseSseBlock(buffer)
      if (data) {
        try {
          yield* handleJson(JSON.parse(data) as Record<string, unknown>, event)
        } catch {
          // ignore
        }
      }
    }

    // A half-written call must never reach an executor. Dropping it (rather
    // than throwing) is recoverable: the finish item says the round is
    // incomplete, and the run loop discards its calls and asks again.
    let droppedIncomplete = false
    if (!incompleteReason) {
      for (const acc of tools.values()) {
        if (emitted.has(acc.callId)) continue
        let complete = Boolean(acc.callId && acc.name)
        if (complete) {
          try {
            JSON.parse(acc.args || '{}')
          } catch {
            complete = false
          }
        }
        if (!complete) {
          droppedIncomplete = true
          continue
        }
        yield* emitTool(acc)
      }
    }
    const reason = droppedIncomplete
      ? INCOMPLETE_TOOL_CALL_REASON
      : (incompleteReason ?? stopReason)
    yield {
      type: 'finish',
      end: sawTerminal ? 'completed' : 'eof',
      ...(reason ? { stopReason: reason } : {}),
    }
  } finally {
    releaseReader(reader)
  }
}

/** `response.usage` (or a top-level `usage`) in either naming convention. */
function responsesUsage(
  json: Record<string, unknown>,
): { promptTokens?: number; completionTokens?: number } | undefined {
  const response = (json.response ?? json) as Record<string, unknown>
  const raw = (response.usage ?? json.usage) as Record<string, unknown> | undefined
  if (!raw || typeof raw !== 'object') return undefined
  const num = (v: unknown): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined
  const promptTokens = num(raw.input_tokens) ?? num(raw.prompt_tokens)
  const completionTokens = num(raw.output_tokens) ?? num(raw.completion_tokens)
  if (promptTokens == null && completionTokens == null) return undefined
  return {
    ...(promptTokens != null ? { promptTokens } : {}),
    ...(completionTokens != null ? { completionTokens } : {}),
  }
}

function parseSseBlock(block: string): { event: string; data: string } {
  let event = ''
  let data = ''
  for (const line of block.split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim()
    if (line.startsWith('data:')) data = line.slice(5).trim()
  }
  return { event, data }
}

function safeParseArgs(args: string): unknown {
  if (!args) return {}
  try {
    return JSON.parse(args)
  } catch {
    return { _raw: args }
  }
}
