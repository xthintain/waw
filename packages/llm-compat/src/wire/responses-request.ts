import { inferToolChoice, prepareStrictOpenAiTools, type LlmToolChoice } from '../tool-choice'
import type { LlmMessage, LlmOpenAiTool } from '../types'

/** OpenAI Chat 风格 messages → Responses API input（借鉴 cc-switch convert_messages_to_input 精简版） */
export function buildResponsesBody(
  model: string,
  _temperature: number,
  messages: LlmMessage[],
  tools?: LlmOpenAiTool[],
  toolChoice?: LlmToolChoice,
): Record<string, unknown> {
  const input: unknown[] = []

  for (const m of messages) {
    if (m.role === 'user') {
      input.push({
        role: 'user',
        content: [{ type: 'input_text', text: m.content }],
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
          name: tc.function.name,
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

  const body: Record<string, unknown> = {
    model,
    input,
    stream: true,
    max_output_tokens: 8192,
  }

  if (tools?.length) {
    const prepared = prepareStrictOpenAiTools(tools)
    body.tools = prepared.map((t) => ({
      type: 'function',
      name: t.function.name,
      description: t.function.description,
      strict: true,
      parameters: t.function.parameters,
    }))
    body.tool_choice = toolChoice ?? inferToolChoice(messages, prepared)
  }

  return body
}
