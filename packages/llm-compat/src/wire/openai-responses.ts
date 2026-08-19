import { buildAuthHeaders } from '../auth'
import { buildUpstreamUrl } from '../endpoint'
import { captureSseResponse } from '../debug/sse-capture'
import { applyReasoningToBody } from '../reasoning'
import { applySamplingToBody } from '../sampling'
import type { LlmStreamItem, LlmWireAdapter, LlmWireContext } from '../types'
import { buildResponsesBody } from './responses-request'
import { readStreamChunk, releaseReader } from './read-stream'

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
    const body = buildResponsesBody(
      profile.model,
      profile.temperature,
      messages,
      tools,
      ctx.toolChoice,
    )
    const reasoningCtx = {
      wireFormat: 'openai_responses' as const,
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
        `Responses LLM failed: ${res.status} ${res.statusText}${errText ? ` · ${errText.slice(0, 200)}` : ''}`,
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
    )
  }
}

export async function* parseResponsesSse(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
): AsyncIterable<LlmStreamItem> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const tools = new Map<string, ToolCallAcc>()
  const emitted = new Set<string>()

  const emitTool = function* (acc: ToolCallAcc): Generator<LlmStreamItem> {
    if (!acc.callId || !acc.name || emitted.has(acc.callId)) return
    emitted.add(acc.callId)
    yield {
      type: 'tool_call',
      tool: acc.name,
      args: safeParseArgs(acc.args),
      callId: acc.callId,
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

        let json: Record<string, unknown>
        try {
          json = JSON.parse(data) as Record<string, unknown>
        } catch {
          continue
        }

        const type = (json.type as string | undefined) ?? event

        if (type === 'response.output_text.delta') {
          const delta = json.delta
          if (typeof delta === 'string' && delta) {
            yield { type: 'text', text: delta }
          }
          continue
        }

        if (
          type === 'response.reasoning_summary_text.delta' ||
          type === 'response.reasoning_text.delta'
        ) {
          const delta = json.delta
          if (typeof delta === 'string' && delta) {
            yield { type: 'thinking', text: delta }
          }
          continue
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
          continue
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
          continue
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
          continue
        }

        if (type === 'response.completed' || type === 'response.done') {
          const response = json.response as Record<string, unknown> | undefined
          const output = (response?.output ?? json.output) as unknown[] | undefined
          if (Array.isArray(output)) {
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
              if (row.type === 'message') {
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
      }
    }

    // 冲刷尾部未以空行结尾的半截 SSE 块
    if (signal.aborted) return
    if (buffer.trim()) {
      const { event, data } = parseSseBlock(buffer)
      if (data) {
        try {
          const json = JSON.parse(data) as Record<string, unknown>
          const type = (json.type as string | undefined) ?? event
          if (
            type === 'response.output_text.delta' &&
            typeof json.delta === 'string' &&
            json.delta
          ) {
            yield { type: 'text', text: json.delta }
          }
          if (
            (type === 'response.reasoning_summary_text.delta' ||
              type === 'response.reasoning_text.delta') &&
            typeof json.delta === 'string' &&
            json.delta
          ) {
            yield { type: 'thinking', text: json.delta }
          }
        } catch {
          // ignore
        }
      }
    }

    for (const acc of tools.values()) {
      yield* emitTool(acc)
    }
  } finally {
    releaseReader(reader)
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
