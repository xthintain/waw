/**
 * Find the tool call a dead host left without a result.
 *
 * A restart happens between the assistant turn being committed and its tool
 * result being appended — that ordering is what makes the conversation
 * resumable at all. The replacement host has to NAME that call to answer it;
 * anything else would either drop the tool round on the floor or invent a
 * second user message the model never saw.
 */
import type { LlmMessage } from '@waw/llm-compat'

export interface DanglingToolCall {
  id: string
  /** The tool that was running, when the stored call still names it. */
  name?: string
}

export function findDanglingToolCall(messages: LlmMessage[]): DanglingToolCall | null {
  const answered = new Set<string>()
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]!
    if (message.role === 'tool' && message.tool_call_id) {
      answered.add(message.tool_call_id)
      continue
    }
    if (message.role !== 'assistant' || !message.tool_calls?.length) continue
    // A parallel batch keeps its order, so report the LAST unanswered call —
    // that is the one the run was executing when the process went down.
    for (let j = message.tool_calls.length - 1; j >= 0; j -= 1) {
      const call = message.tool_calls[j]!
      if (answered.has(call.id)) continue
      return { id: call.id, ...(call.function?.name ? { name: call.function.name } : {}) }
    }
  }
  return null
}
