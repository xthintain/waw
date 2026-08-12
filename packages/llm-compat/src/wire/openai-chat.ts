import { buildAuthHeaders } from '../auth'
import { buildUpstreamUrl } from '../endpoint'
import { applyReasoningToBody } from '../reasoning'
import type { LlmOpenAiTool, LlmStreamItem, LlmWireAdapter, LlmWireContext } from '../types'

interface ToolCallAcc {
  id: string
  name: string
  args: string
}

export class OpenAiChatWire implements LlmWireAdapter {
  readonly wireFormat = 'openai_chat' as const

  async *stream(ctx: LlmWireContext): AsyncIterable<LlmStreamItem> {
    const { profile, messages, signal, tools } = ctx
    const apiKey = profile.apiKey?.trim()
    if (!apiKey) {
      throw new Error('LLM provider apiKey is required')
    }

    const url = buildUpstreamUrl(profile.baseUrl, 'openai_chat')
    const apiMessages = ctx.systemPrompt?.trim()
      ? [{ role: 'system', content: ctx.systemPrompt.trim() }, ...messages]
      : messages
    const body: Record<string, unknown> = {
      model: profile.model,
      temperature: profile.temperature,
      stream: true,
      messages: apiMessages,
    }
    if (tools?.length) body.tools = tools
    applyReasoningToBody(
      {
        wireFormat: 'openai_chat',
        baseUrl: profile.baseUrl,
        model: profile.model,
      },
      body,
      ctx.reasoningEffort,
    )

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
        `LLM request failed: ${res.status} ${res.statusText} (${url})${errText ? ` · ${errText.slice(0, 200)}` : ''}`,
      )
    }

    yield* parseOpenAiSse(res.body, signal)
  }
}

export async function* parseOpenAiSse(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
): AsyncIterable<LlmStreamItem> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  const acc = new Map<number, ToolCallAcc>()
  let buffer = ''

  try {
    for (;;) {
      if (signal.aborted) break
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed.startsWith('data:')) continue
        const data = trimmed.slice(5).trim()
        if (data === '[DONE]') {
          for (const a of acc.values()) {
            yield { type: 'tool_call', tool: a.name, args: safeParseArgs(a.args), callId: a.id }
          }
          return
        }
        const delta = extractOpenAiDelta(data)
        if (delta?.reasoning) yield { type: 'thinking', text: delta.reasoning }
        if (delta?.content) yield { type: 'text', text: delta.content }
        if (delta?.toolCalls) {
          for (const tc of delta.toolCalls) {
            const idx = tc.index ?? 0
            const cur = acc.get(idx) ?? { id: '', name: '', args: '' }
            if (tc.id) cur.id = tc.id
            if (tc.function?.name) cur.name += tc.function.name
            if (tc.function?.arguments) cur.args += tc.function.arguments
            acc.set(idx, cur)
          }
        }
      }
    }
    for (const a of acc.values()) {
      if (a.id && a.name) {
        yield { type: 'tool_call', tool: a.name, args: safeParseArgs(a.args), callId: a.id }
      }
    }
  } finally {
    reader.releaseLock()
  }
}

function extractOpenAiDelta(data: string):
  | {
      content?: string
      reasoning?: string
      toolCalls?: Array<{
        index?: number
        id?: string
        function?: { name?: string; arguments?: string }
      }>
    }
  | undefined {
  try {
    const json = JSON.parse(data) as {
      choices?: Array<{
        delta?: {
          content?: string
          reasoning_content?: string
          reasoning?: string
          tool_calls?: Array<{
            index?: number
            id?: string
            function?: { name?: string; arguments?: string }
          }>
        }
      }>
    }
    const d = json.choices?.[0]?.delta
    const reasoning =
      (typeof d?.reasoning_content === 'string' && d.reasoning_content) ||
      (typeof d?.reasoning === 'string' && d.reasoning) ||
      undefined
    return {
      content: d?.content,
      reasoning: reasoning || undefined,
      toolCalls: d?.tool_calls,
    }
  } catch {
    return undefined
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

export function toOpenAiTools(tools: LlmOpenAiTool[] | undefined): LlmOpenAiTool[] | undefined {
  return tools
}
