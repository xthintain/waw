import type { LlmMessage } from './types'
import { stripHistoricalImages } from './strip-historical-images'

type AssistantMsg = Extract<LlmMessage, { role: 'assistant' }>
type ToolMsg = Extract<LlmMessage, { role: 'tool' }>

/**
 * 发给模型前只保留「正在执行」的那一轮原生 tool_call。
 *
 * 上游 chat 模板会把对话里每一条 assistant.tool_calls 编进并行 function 槽；
 * 历史调用若原样回放，服务端会同时索引全部 tool_call（多槽/多线程一直扫旧调用）。
 * 以前把旧调用改写成 assistant 正文是为了摘掉槽位，但模型会把那段正文当成自己说过的话再发给用户。
 *
 * 规则：
 * - 最后一条是 tool 结果：只把这一次以 assistant.tool_calls + role:tool 下发
 * - 更早的调用：去掉 tool_calls，结果改挂 user（事实记录，不占 function 槽，也不是助手发言）
 * - 没有打开的 tool 回合：对话里不出现任何协议 tool_call
 */
export function prepareMessagesForWire(messages: LlmMessage[]): LlmMessage[] {
  if (messages.length === 0) return messages
  return stripHistoricalImages(flattenToolHistory(messages))
}

function flattenToolHistory(messages: LlmMessage[]): LlmMessage[] {
  const lastIdx = messages.length - 1
  const last = messages[lastIdx]!
  if (last.role !== 'tool' || !last.tool_call_id) {
    return archiveCompletedToolRounds(messages)
  }

  const assistantIdx = findAssistantForCall(messages, last.tool_call_id, lastIdx)
  if (assistantIdx < 0) return archiveCompletedToolRounds(messages)

  const assistant = messages[assistantIdx] as AssistantMsg
  const keptCall = assistant.tool_calls?.find((tc) => tc.id === last.tool_call_id)
  if (!keptCall) return archiveCompletedToolRounds(messages)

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

  const head = archiveCompletedToolRounds(before)
  const sibling = formatArchivedRound(
    { role: 'assistant', tool_calls: otherCalls.length ? otherCalls : undefined },
    otherTools,
  )
  if (sibling) head.push({ role: 'user', content: sibling })
  head.push(...archiveCompletedToolRounds(extras))

  const protocol: AssistantMsg = { role: 'assistant', tool_calls: [keptCall] }
  const text = assistant.content?.trim()
  if (text) protocol.content = text
  return [...head, protocol, last]
}

function findAssistantForCall(messages: LlmMessage[], callId: string, beforeIdx: number): number {
  for (let i = beforeIdx - 1; i >= 0; i--) {
    const m = messages[i]!
    if (m.role === 'assistant' && m.tool_calls?.some((tc) => tc.id === callId)) return i
  }
  return -1
}

function archiveCompletedToolRounds(messages: LlmMessage[]): LlmMessage[] {
  const out: LlmMessage[] = []
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]!
    if (m.role === 'user') {
      out.push(m)
      continue
    }
    if (m.role === 'tool') {
      const archived = formatArchivedRound({ role: 'assistant' }, [m])
      if (archived) out.push({ role: 'user', content: archived })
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
    const text = m.content?.trim()
    if (text) out.push({ role: 'assistant', content: text })
    const archived = formatArchivedRound(m, tools)
    if (archived) out.push({ role: 'user', content: archived })
    i = j - 1
  }
  return out
}

function formatArchivedRound(assistant: AssistantMsg, tools: ToolMsg[]): string {
  const byId = new Map(tools.map((t) => [t.tool_call_id, t]))
  const chunks: string[] = []
  const seen = new Set<string>()
  for (const tc of assistant.tool_calls ?? []) {
    seen.add(tc.id)
    chunks.push(
      formatArchivedCall(tc.function.name, tc.function.arguments, byId.get(tc.id)?.content),
    )
  }
  for (const t of tools) {
    if (seen.has(t.tool_call_id)) continue
    chunks.push(formatArchivedCall(undefined, undefined, t.content))
  }
  return chunks.join('\n\n')
}

function formatArchivedCall(
  name: string | undefined,
  args: string | undefined,
  output?: string,
): string {
  const lines = ['[历史工具结果 · 非当前调用，勿当作助手正文复述]']
  if (name) lines.push(`name: ${name}`)
  const trimmed = args?.trim()
  if (trimmed && trimmed !== '{}') lines.push(`arguments: ${trimmed}`)
  lines.push(`output:\n${output || '(无返回)'}`)
  return lines.join('\n')
}
