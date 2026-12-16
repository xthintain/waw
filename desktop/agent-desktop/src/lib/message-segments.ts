/**
 * 助手回合时间线的写入规则。
 *
 * 桌面端把正文 / 工具 / 思考拆成独立数组后，渲染只能按固定顺序堆叠；这里用
 * 一条有序的 `segments` 把「正文 → 随后的工具 → 再正文」的到达顺序留下来。
 * 所有正文写入（流式提交、提示、错误、压缩提示、历史回放、demo 打字）都必须
 * 经过本文件的 helper，并保持 `message.text === 所有 text 段拼接`。
 */
import type { TuiNotice } from '@waw/shared-types'
import type { ChatMessage, CompactionCardData, MessageSegment } from '../types'
import { upsertNotices } from './notice-state'

/** 消息当前的时间线；旧消息没有 segments 时退回固定顺序「工具 → 压缩 → 改动 → 正文」。 */
export function segmentsOf(message: ChatMessage): MessageSegment[] {
  if (message.segments && message.segments.length > 0) return message.segments
  const out: MessageSegment[] = message.tools.map((tool) => ({ kind: 'tool', id: tool.id }))
  for (const c of message.compactions ?? []) out.push({ kind: 'compaction', id: c.id })
  for (const n of message.notices ?? []) out.push({ kind: 'notice', id: n.key })
  if (message.changes?.length) out.push({ kind: 'changes' })
  if (message.text) out.push({ kind: 'text', text: message.text })
  return out
}

/**
 * 可写副本。显式的空数组是「新消息，还没有时间线」，不能当成旧消息回退到
 * 固定顺序——否则刚追加的工具会被误判为已在时间线里。
 */
function materialize(message: ChatMessage): MessageSegment[] {
  const segments = message.segments !== undefined ? message.segments : segmentsOf(message)
  return segments.map((segment) => ({ ...segment }))
}

export function textOf(segments: readonly MessageSegment[]): string {
  return segments.map((segment) => (segment.kind === 'text' ? segment.text : '')).join('')
}

function withSegments(message: ChatMessage, segments: MessageSegment[]): ChatMessage {
  return { ...message, segments, text: textOf(segments) }
}

/**
 * 追加正文。末段是正文时并入同一段，否则在工具/改动之后新起一段——这正是
 * 「连续工具一栏，正文打断」的边界。
 */
export function appendText(message: ChatMessage, text: string): ChatMessage {
  if (!text) return message
  const segments = materialize(message)
  const last = segments[segments.length - 1]
  if (last?.kind === 'text') {
    segments[segments.length - 1] = { kind: 'text', text: last.text + text }
  } else {
    segments.push({ kind: 'text', text })
  }
  return withSegments(message, segments)
}

/**
 * `assistant-text`（整段替换）的语义：调用方都在重发「完整正文」。
 *
 * - 新文本以当前正文为前缀（demo 的累积打字、失败提示）时只追加增量，绝不
 *   重复已渲染的段落；
 * - 真正的重写则把全部正文收成一段，放回最后一段正文原来的位置，工具顺序不变。
 */
export function setText(message: ChatMessage, text: string): ChatMessage {
  if (text === message.text) return message
  if (message.text && text.startsWith(message.text)) {
    return appendText(message, text.slice(message.text.length))
  }
  if (!message.text) return appendText(message, text)
  const segments = materialize(message)
  let lastText = -1
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    if (segments[i]?.kind === 'text') {
      lastText = i
      break
    }
  }
  const kept: MessageSegment[] = segments.filter((segment) => segment.kind !== 'text')
  const before = segments
    .slice(0, lastText < 0 ? segments.length : lastText)
    .filter((segment) => segment.kind !== 'text').length
  kept.splice(lastText < 0 ? kept.length : before, 0, { kind: 'text', text })
  return withSegments(message, kept)
}

/** 新工具卡落进时间线；同一个 id 只记一次。 */
export function appendTool(message: ChatMessage, id: string): ChatMessage {
  if (!id) return message
  const segments = materialize(message)
  if (segments.some((segment) => segment.kind === 'tool' && segment.id === id)) return message
  segments.push({ kind: 'tool', id })
  return withSegments(message, segments)
}

/** 迟到的工具结果补了卡，就补上它的段（幂等）。 */
export function ensureToolSegment(message: ChatMessage, id: string): ChatMessage {
  return appendTool(message, id)
}

/**
 * 文件改动 tally 的落点。宿主每次 run 只发一次；回放重复到达时移动到当前末尾，
 * 不叠加多个标记。最终正文随后追加，于是「改动卡 → 总结」保持原样。
 */
export function setChangesMarker(message: ChatMessage): ChatMessage {
  const segments: MessageSegment[] = materialize(message).filter(
    (segment) => segment.kind !== 'changes',
  )
  segments.push({ kind: 'changes' })
  return withSegments(message, segments)
}

/** 结构化上下文压缩卡落点：写入 `compactions` 并在时间线末尾挂入标记，不写入正文文本。 */
export function appendCompaction(
  message: ChatMessage,
  compaction: CompactionCardData,
): ChatMessage {
  const existing = message.compactions ?? []
  const segments = materialize(message)
  // Deduplicate exact same archiveId, id, or identical live/HTTP compaction receipt.
  if (
    existing.some(
      (item) =>
        item.id === compaction.id ||
        (Boolean(compaction.archiveId) && item.archiveId === compaction.archiveId) ||
        (item.at !== undefined &&
          compaction.at !== undefined &&
          item.at === compaction.at &&
          item.beforeTokens === compaction.beforeTokens &&
          item.afterTokens === compaction.afterTokens &&
          item.droppedCount === compaction.droppedCount),
    )
  ) {
    return message
  }
  const compactions = [...existing, compaction]
  segments.push({ kind: 'compaction', id: compaction.id })
  return withSegments({ ...message, compactions }, segments)
}

/** Structured notice 落点：同一 key upsert 合并，只有首次出现才追加时间线段。 */
export function appendNotice(message: ChatMessage, notice: TuiNotice): ChatMessage {
  const { notices, isNew, changed } = upsertNotices(message.notices, notice)
  if (!changed) return message
  const segments = materialize(message)
  if (isNew) {
    const key = notices[notices.length - 1]!.key
    if (!segments.some((segment) => segment.kind === 'notice' && segment.id === key)) {
      segments.push({ kind: 'notice', id: key })
    }
  }
  return withSegments({ ...message, notices }, segments)
}

const COMPACT_NOTE = /(?:\n)?（提示）(?:已压缩|已达 90%)[^\n]*\n?/g

/** 压缩提示只留最新一条：先清掉旧提示段，再让调用方追加新行。 */
export function stripCompactNotes(message: ChatMessage): ChatMessage {
  const segments = materialize(message)
    .map((segment) =>
      segment.kind === 'text'
        ? { ...segment, text: segment.text.replace(COMPACT_NOTE, '') }
        : segment,
    )
    .filter((segment) => segment.kind !== 'text' || segment.text.length > 0)
  return withSegments(message, segments)
}
