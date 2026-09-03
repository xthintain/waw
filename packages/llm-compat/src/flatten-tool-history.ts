import type { LlmMessage } from './types'

type AssistantMsg = Extract<LlmMessage, { role: 'assistant' }>
type ToolMsg = Extract<LlmMessage, { role: 'tool' }>

/**
 * 发给模型前折叠 tool 历史。每个 tool 调用是一次完整对话。
 * - 最后一条是 tool 结果：只保留这一次的 assistant.tool_calls（单条）+ 该 tool；更早的全收成普通消息
 * - 否则：全部收成普通消息，不带协议 tool_call
 */
export function prepareMessagesForWire(messages: LlmMessage[]): LlmMessage[] {
  if (messages.length === 0) return messages
  const lastIdx = messages.length - 1
  const last = messages[lastIdx]!
  if (last.role !== 'tool' || !last.tool_call_id) {
    return flattenCompletedToolRounds(messages)
  }

  const assistantIdx = findAssistantForCall(messages, last.tool_call_id, lastIdx)
  if (assistantIdx < 0) return flattenCompletedToolRounds(messages)

  const assistant = messages[assistantIdx] as AssistantMsg
  const keptCall = assistant.tool_calls?.find((tc) => tc.id === last.tool_call_id)
  if (!keptCall) return flattenCompletedToolRounds(messages)

  const otherCalls = (assistant.tool_calls ?? []).filter((tc) => tc.id !== last.tool_call_id)
  const before = messages.slice(0, assistantIdx)
  const between = messages.slice(assistantIdx + 1, lastIdx)
  const otherIds = new Set(otherCalls.map((tc) => tc.id))
  const otherTools: ToolMsg[] = []
  const extras: LlmMessage[] = []
  for (const m of between) {
    if (m.role === 'tool' && otherIds.has(m.tool_call_id)) otherTools.push(m)
    else extras.push(m)
  }

  const head = flattenCompletedToolRounds(before)
  if (assistant.content?.trim() || otherCalls.length) {
    head.push(
      formatCompletedRound(
        {
          role: 'assistant',
          content: assistant.content,
          tool_calls: otherCalls.length ? otherCalls : undefined,
        },
        otherTools,
      ),
    )
  }
  head.push(...flattenCompletedToolRounds(extras))

  return [...head, { role: 'assistant', tool_calls: [keptCall] }, last]
}

/** 最后一次 tool 对应的 assistant 下标；没有可保留的协议回合则返回 messages.length。 */
export function openToolRoundStartIndex(messages: LlmMessage[]): number {
  if (messages.length === 0) return 0
  const last = messages[messages.length - 1]!
  if (last.role !== 'tool' || !last.tool_call_id) return messages.length
  const idx = findAssistantForCall(messages, last.tool_call_id, messages.length - 1)
  return idx >= 0 ? idx : messages.length
}

function findAssistantForCall(messages: LlmMessage[], callId: string, beforeIdx: number): number {
  for (let i = beforeIdx - 1; i >= 0; i--) {
    const m = messages[i]!
    if (m.role === 'assistant' && m.tool_calls?.some((tc) => tc.id === callId)) return i
  }
  return -1
}

function flattenCompletedToolRounds(messages: LlmMessage[]): LlmMessage[] {
  const out: LlmMessage[] = []
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]!
    if (m.role === 'user') {
      out.push(m)
      continue
    }
    if (m.role === 'tool') {
      out.push({ role: 'assistant', content: formatStrayTool(m) })
      continue
    }
    if (!m.tool_calls?.length) {
      out.push(m)
      continue
    }
    const tools: ToolMsg[] = []
    let j = i + 1
    while (j < messages.length && messages[j]!.role === 'tool') {
      tools.push(messages[j] as ToolMsg)
      j += 1
    }
    out.push(formatCompletedRound(m, tools))
    i = j - 1
  }
  return out
}

function formatCompletedRound(assistant: AssistantMsg, tools: ToolMsg[]): LlmMessage {
  const byId = new Map(tools.map((t) => [t.tool_call_id, t]))
  const parts: string[] = []
  const text = assistant.content?.trim()
  if (text) parts.push(text)
  const seen = new Set<string>()
  for (const tc of assistant.tool_calls ?? []) {
    seen.add(tc.id)
    parts.push(`已完成工具 ${tc.function.name}`)
    const args = tc.function.arguments?.trim()
    if (args && args !== '{}') parts.push(`参数: ${args}`)
    const result = byId.get(tc.id)
    parts.push(`结果:\n${result?.content || '(无返回)'}`)
  }
  for (const t of tools) {
    if (!seen.has(t.tool_call_id)) parts.push(formatStrayTool(t))
  }
  return { role: 'assistant', content: parts.join('\n') || '(已完成工具调用)' }
}

function formatStrayTool(t: ToolMsg): string {
  return t.tool_call_id ? `工具结果 (${t.tool_call_id}):\n${t.content}` : `工具结果:\n${t.content}`
}
