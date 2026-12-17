import { prepareMessagesForWire } from '../flatten-tool-history'
import { resolveMaxOutputTokens } from '../limits'
import { inferToolChoice, prepareStrictOpenAiTools, type LlmToolChoice } from '../tool-choice'
import type { LlmMessage, LlmOpenAiTool, LlmUserContent } from '../types'
import { wireToolNameMapFromContext, type WireToolNameMap } from './tool-name'

/** OpenAI Chat 风格 messages → Responses API input（借鉴 cc-switch convert_messages_to_input 精简版） */
export function buildResponsesBody(
  model: string,
  _temperature: number,
  messages: LlmMessage[],
  tools?: LlmOpenAiTool[],
  toolChoice?: LlmToolChoice,
  systemPrompt?: string,
  names?: WireToolNameMap,
  maxOutputTokens?: number,
): Record<string, unknown> {
  const outbound = prepareMessagesForWire(messages)
  const map = names ?? wireToolNameMapFromContext(tools, outbound)
  const input: unknown[] = []

  for (const m of outbound) {
    if (m.role === 'user') {
      input.push({
        role: 'user',
        content: userContentToResponses(m.content),
      })
      continue
    }

    if (m.role === 'assistant') {
      if (m.content) {
        input.push({
          role: 'assistant',
          content: [{ type: 'output_text', text: m.content }],
        })
      }
      for (const tc of m.tool_calls ?? []) {
        input.push({
          type: 'function_call',
          call_id: tc.id,
          name: map.encode(tc.function.name),
          arguments: tc.function.arguments || '{}',
        })
      }
      continue
    }

    if (m.role === 'tool') {
      input.push({
        type: 'function_call_output',
        call_id: m.tool_call_id,
        output: m.content,
      })
    }
  }

  sealMissingFunctionCallOutputs(input)

  const body: Record<string, unknown> = {
    model,
    input,
    stream: true,
    max_output_tokens: resolveMaxOutputTokens(maxOutputTokens),
  }

  const instructions = systemPrompt?.trim()
  if (instructions) {
    body.instructions = instructions
  }

  if (tools?.length) {
    const prepared = prepareStrictOpenAiTools(tools)
    body.tools = prepared.map((t) => ({
      type: 'function',
      name: map.encode(t.function.name),
      description: t.function.description,
      strict: true,
      parameters: t.function.parameters,
    }))
    body.tool_choice = toolChoice ?? inferToolChoice(outbound, prepared)
  }

  return body
}

/** Responses：文本 input_text；图片 input_image.image_url 为字符串（与 Chat Completions 的 image_url 对象不同）。 */
function userContentToResponses(content: LlmUserContent): unknown[] {
  if (typeof content === 'string') {
    return [{ type: 'input_text', text: content }]
  }
  const out: unknown[] = []
  for (const part of content) {
    if (part.type === 'text') {
      out.push({ type: 'input_text', text: part.text })
      continue
    }
    out.push({ type: 'input_image', image_url: part.image_url.url })
  }
  return out.length ? out : [{ type: 'input_text', text: '' }]
}

/** Responses：每个 function_call 必须有同 call_id 的 output；打断时 runner 可能只落了 call。 */
const INTERRUPTED_TOOL_OUTPUT = '{"interrupted":true}'

function sealMissingFunctionCallOutputs(input: unknown[]): void {
  const have = new Set<string>()
  for (const raw of input) {
    const row = raw as { type?: string; call_id?: string }
    if (row.type === 'function_call_output' && row.call_id) have.add(row.call_id)
  }
  const missing: string[] = []
  for (const raw of input) {
    const row = raw as { type?: string; call_id?: string }
    if (row.type === 'function_call' && row.call_id && !have.has(row.call_id)) {
      missing.push(row.call_id)
      have.add(row.call_id)
    }
  }
  for (const callId of missing) {
    input.push({
      type: 'function_call_output',
      call_id: callId,
      output: INTERRUPTED_TOOL_OUTPUT,
    })
  }
}
