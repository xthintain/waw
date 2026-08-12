import type { LlmMessage, LlmOpenAiTool } from '../types'

/** OpenAI Chat 风格 messages → Responses API input（借鉴 cc-switch convert_messages_to_input 精简版） */
export function buildResponsesBody(
  model: string,
  temperature: number,
  messages: LlmMessage[],
  tools?: LlmOpenAiTool[],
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
    temperature,
    stream: true,
    max_output_tokens: 8192,
  }

  if (tools?.length) {
    body.tools = tools.map((t) => ({
      type: 'function',
      name: t.function.name,
      description: t.function.description,
      parameters: t.function.parameters,
    }))
  }

  return body
}
