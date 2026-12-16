/**
 * 把助手回合的时间线折成渲染分组。
 *
 * 规则：连续工具合成一栏，正文相邻合并，正文出现即断开工具栏；文件改动卡在
 * tally 的落点出现一次。没有时间线的旧消息退回「工具 → 改动 → 正文」。
 */
import type { TuiNotice } from '@waw/shared-types'
import type { ChatMessage, CompactionCardData, ToolCard } from '../types'
import { segmentsOf } from './message-segments'

export type ResponseGroup =
  | { kind: 'text'; key: string; text: string }
  | { kind: 'tools'; key: string; tools: ToolCard[] }
  | { kind: 'compaction'; key: string; compaction: CompactionCardData }
  | { kind: 'changes'; key: string }
  | { kind: 'notice'; key: string; notice: TuiNotice }

function toolsGroup(tools: ToolCard[]): ResponseGroup {
  return { kind: 'tools', key: `tools-${tools[0]?.id ?? 'none'}`, tools }
}

export function responseGroups(message: ChatMessage): ResponseGroup[] {
  const groups: ResponseGroup[] = []
  const toolsById = new Map(message.tools.map((tool) => [tool.id, tool]))
  const compactionsById = new Map((message.compactions ?? []).map((item) => [item.id, item]))
  const noticesById = new Map((message.notices ?? []).map((item) => [item.key, item]))
  const seen = new Set<string>()
  const seenCompactions = new Set<string>()
  const seenNotices = new Set<string>()
  let sawChanges = false

  for (const segment of segmentsOf(message)) {
    if (segment.kind === 'text') {
      if (!segment.text) continue
      const last = groups[groups.length - 1]
      if (last?.kind === 'text') last.text += segment.text
      else groups.push({ kind: 'text', key: `text-${groups.length}`, text: segment.text })
      continue
    }
    if (segment.kind === 'compaction') {
      const card = compactionsById.get(segment.id)
      if (!card || seenCompactions.has(card.id)) continue
      seenCompactions.add(card.id)
      groups.push({ kind: 'compaction', key: `compaction-${card.id}`, compaction: card })
      continue
    }
    if (segment.kind === 'notice') {
      const notice = noticesById.get(segment.id)
      if (!notice || seenNotices.has(notice.key)) continue
      seenNotices.add(notice.key)
      groups.push({ kind: 'notice', key: `notice-${notice.key}`, notice })
      continue
    }
    if (segment.kind === 'changes') {
      // The marker is a position, not a card: the card itself comes from the
      // turn's merged change list.
      if (sawChanges || !message.changes?.length) continue
      sawChanges = true
      groups.push({ kind: 'changes', key: 'changes' })
      continue
    }
    const tool = toolsById.get(segment.id)
    if (!tool || seen.has(tool.id)) continue
    seen.add(tool.id)
    const last = groups[groups.length - 1]
    if (last?.kind === 'tools') last.tools.push(tool)
    else groups.push(toolsGroup([tool]))
  }

  // A card no segment points at still has to render. Keep the final prose last:
  // merge it into an adjacent batch, or open one just above the trailing text.
  const loose = message.tools.filter((tool) => !seen.has(tool.id))
  if (loose.length > 0) {
    const tail = groups[groups.length - 1]
    const prev = groups[groups.length - 2]
    if (tail?.kind === 'tools') tail.tools.push(...loose)
    else if (tail?.kind === 'text' && prev?.kind === 'tools') prev.tools.push(...loose)
    else if (tail?.kind === 'text') groups.splice(groups.length - 1, 0, toolsGroup(loose))
    else groups.push(toolsGroup(loose))
  }

  // Defensive rule for a compaction card whose segment marker was not written.
  const looseCompactions = (message.compactions ?? []).filter(
    (item) => !seenCompactions.has(item.id),
  )
  for (const card of looseCompactions) {
    const tail = groups[groups.length - 1]
    const group: ResponseGroup = {
      kind: 'compaction',
      key: `compaction-${card.id}`,
      compaction: card,
    }
    if (tail?.kind === 'text') groups.splice(groups.length - 1, 0, group)
    else groups.push(group)
  }

  // Defensive rule for a notice whose segment marker was not written.
  const looseNotices = (message.notices ?? []).filter((item) => !seenNotices.has(item.key))
  for (const notice of looseNotices) {
    const tail = groups[groups.length - 1]
    const group: ResponseGroup = { kind: 'notice', key: `notice-${notice.key}`, notice }
    if (tail?.kind === 'text') groups.splice(groups.length - 1, 0, group)
    else groups.push(group)
  }

  // Same defensive rule for a change card whose marker was never written.
  if (!sawChanges && message.changes?.length) {
    const tail = groups[groups.length - 1]
    if (tail?.kind === 'text')
      groups.splice(groups.length - 1, 0, { kind: 'changes', key: 'changes' })
    else groups.push({ kind: 'changes', key: 'changes' })
  }

  return groups
}
