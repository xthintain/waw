import { buildAuthHeaders } from '../auth'
import {
  buildDsmlToolsSystemAppendix,
  DsmlTextExtractor,
  encodeMessagesForDsmlCompat,
} from '../dsml'
import { buildUpstreamUrl } from '../endpoint'
import { applyReasoningToBody } from '../reasoning'
import type {
  LlmOpenAiTool,
  LlmReasoningEffort,
  LlmStreamItem,
  LlmWireAdapter,
  LlmWireContext,
} from '../types'

interface ToolCallAcc {
  id: string
  name: string
  args: string
}

/** 组装 OpenAI Chat Completions 请求体；不下发 sampling（temperature 等），用官方/上游默认 */
export function buildOpenAiChatRequestBody(opts: {
  model: string
  /** 保留入参以兼容调用方；不再写入请求体 */
  temperature?: number
  /** OpenAI chat messages（含可选 system 前缀） */
  messages: unknown[]
  tools?: LlmOpenAiTool[]
  presetId?: string
  baseUrl?: string
  reasoningEffort?: LlmReasoningEffort
}): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: opts.model,
    stream: true,
    messages: opts.messages,
  }
  if (opts.tools?.length) {
    body.tools = opts.tools
    body.tool_choice = 'auto'
  }
  applyReasoningToBody(
    {
      wireFormat: 'openai_chat',
      baseUrl: opts.baseUrl,
      model: opts.model,
      presetId: opts.presetId,
    },
    body,
    opts.reasoningEffort,
  )
  return body
}

export class OpenAiChatWire implements LlmWireAdapter {
  readonly wireFormat = 'openai_chat' as const

  async *stream(ctx: LlmWireContext): AsyncIterable<LlmStreamItem> {
    const { profile, messages, signal, tools } = ctx
    const apiKey = profile.apiKey?.trim() ?? ''
    const dsmlCompat = Boolean(profile.dsmlCompat)

    const url = buildUpstreamUrl(profile.baseUrl, 'openai_chat')
    let systemPrompt = ctx.systemPrompt?.trim() ?? ''
    let apiMessages: unknown[] = messages
    if (dsmlCompat) {
      if (tools?.length) {
        const appendix = buildDsmlToolsSystemAppendix(tools)
        systemPrompt = systemPrompt ? `${systemPrompt}\n\n${appendix}` : appendix
      }
      apiMessages = encodeMessagesForDsmlCompat(messages)
    }
    if (systemPrompt) {
      apiMessages = [{ role: 'system', content: systemPrompt }, ...apiMessages]
    }
    const body = buildOpenAiChatRequestBody({
      model: profile.model,
      temperature: profile.temperature,
      messages: apiMessages,
      tools,
      presetId: profile.presetId,
      baseUrl: profile.baseUrl,
      reasoningEffort: ctx.reasoningEffort,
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
        `LLM request failed: ${res.status} ${res.statusText} (${url})${errText ? ` · ${errText.slice(0, 200)}` : ''}`,
      )
    }

    if (dsmlCompat) {
      yield* parseOpenAiSseWithDsml(res.body, signal)
    } else {
      yield* parseOpenAiSse(res.body, signal)
    }
  }
}

export async function* parseOpenAiSse(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
): AsyncIterable<LlmStreamItem> {
  yield* parseOpenAiSseInner(body, signal, false)
}

/** 解析 SSE，并把正文中的 DSML tool_calls 收成结构化 tool_call */
export async function* parseOpenAiSseWithDsml(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
): AsyncIterable<LlmStreamItem> {
  yield* parseOpenAiSseInner(body, signal, true)
}

async function* parseOpenAiSseInner(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  dsmlCompat: boolean,
): AsyncIterable<LlmStreamItem> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  const acc = new Map<number, ToolCallAcc>()
  const dsml = dsmlCompat ? new DsmlTextExtractor() : null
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
          if (dsml) {
            for (const item of dsml.finish()) yield item
          }
          for (const a of acc.values()) {
            yield { type: 'tool_call', tool: a.name, args: safeParseArgs(a.args), callId: a.id }
          }
          return
        }
        const delta = extractOpenAiDelta(data)
        if (delta?.reasoning) yield { type: 'thinking', text: delta.reasoning }
        if (delta?.content) {
          if (dsml) {
            for (const item of dsml.push(delta.content)) yield item
          } else {
            yield { type: 'text', text: delta.content }
          }
        }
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
    if (dsml) {
      for (const item of dsml.finish()) yield item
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
          content?: string | null
          reasoning_content?: string
          reasoning?: string
          tool_calls?: Array<{
            index?: number
            id?: string
            function?: { name?: string; arguments?: string }
          }>
        }
        message?: {
          content?: string | null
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
    const choice = json.choices?.[0]
    const d = choice?.delta
    const m = choice?.message
    const reasoning =
      (typeof d?.reasoning_content === 'string' && d.reasoning_content) ||
      (typeof d?.reasoning === 'string' && d.reasoning) ||
      (typeof m?.reasoning_content === 'string' && m.reasoning_content) ||
      (typeof m?.reasoning === 'string' && m.reasoning) ||
      undefined
    const content =
      (typeof d?.content === 'string' && d.content) ||
      (typeof m?.content === 'string' && m.content) ||
      undefined
    return {
      content: content || undefined,
      reasoning: reasoning || undefined,
      toolCalls: d?.tool_calls ?? m?.tool_calls,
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
