import type { ChatMessage, ToolCard, ThinkingPart } from '../types'
import { isSwitchNote } from './meta-notes'
import { mergeChanges, parseEditNote } from '../lib/file-edits'
import { compactionFromBlock, isCompactionMetaBlock } from '../lib/compaction-card'
import {
  appendCompaction,
  appendNotice,
  appendText,
  appendTool,
  setChangesMarker,
} from '../lib/message-segments'
import { normalizeNotice } from '../lib/notice-state'
import { noticeFromLegacyMeta } from '../lib/notice-parse'
import type { TuiStreamBlock } from './tui-types'

/** Map TUI session blocks → desktop chat messages for /resume（对齐 web 块语义）。 */
export function messagesFromTuiBlocks(blocks: TuiStreamBlock[]): ChatMessage[] {
  const out: ChatMessage[] = []
  let assistant: ChatMessage | null = null
  let lastLegacyRetryKey: string | null = null

  const ensureAssistant = (): ChatMessage => {
    if (!assistant) {
      assistant = {
        id: crypto.randomUUID(),
        role: 'assistant',
        text: '',
        tools: [],
        thinking: [],
        segments: [],
      }
      out.push(assistant)
    }
    return assistant
  }

  /**
   * 时间线 helper 返回新消息对象；消息在 `out` 里始终是最后一条（只有 user
   * 块会重置 assistant），所以换掉末尾引用即可。
   */
  const updateAssistant = (next: ChatMessage): ChatMessage => {
    assistant = next
    out[out.length - 1] = next
    return next
  }

  const finishThinking = () => {
    if (!assistant?.thinking.length) return
    const last = assistant.thinking[assistant.thinking.length - 1]
    if (last && last.status === 'streaming') {
      last.status = 'done'
      last.finishedAt = Date.now()
    }
  }

  for (const block of blocks) {
    switch (block.kind) {
      case 'user': {
        assistant = null
        lastLegacyRetryKey = null
        out.push({
          id: crypto.randomUUID(),
          role: 'user',
          text: block.text,
          tools: [],
          thinking: [],
          // History keeps names and sizes, never bytes: the host's store is the
          // only place that can hand them back, same as the web agent's refs.
          ...(block.attachments?.length
            ? {
                attachments: block.attachments.map((a) => ({
                  id: '',
                  name: a.name,
                  size: a.size,
                  contentType: a.contentType,
                })),
              }
            : {}),
        })
        break
      }
      case 'text': {
        finishThinking()
        updateAssistant(appendText(ensureAssistant(), block.text))
        break
      }
      case 'thinking': {
        const msg = ensureAssistant()
        const thinking = [...msg.thinking]
        const last = thinking[thinking.length - 1]
        if (last && last.status === 'streaming') {
          thinking[thinking.length - 1] = { ...last, text: last.text + (block.text ?? '') }
        } else {
          const part: ThinkingPart = {
            id: crypto.randomUUID(),
            text: block.text ?? '',
            status: 'done',
            startedAt: Date.now(),
            finishedAt: Date.now(),
          }
          thinking.push(part)
        }
        msg.thinking = thinking
        break
      }
      case 'meta': {
        finishThinking()
        // Same rule as the live mapper: the edit tally rebuilds as a card, not
        // as a plain prose paragraph. Old transcripts carry only text.
        const changes = block.err
          ? null
          : ((block.files?.length ? block.files : parseEditNote(block.text)) ?? null)
        if (changes?.length) {
          const msg = ensureAssistant()
          msg.changes = mergeChanges(msg.changes, changes)
          updateAssistant(setChangesMarker(msg))
          break
        }
        if (block.metaKind === 'notice' && block.notice) {
          updateAssistant(appendNotice(ensureAssistant(), normalizeNotice(block.notice)))
          break
        }
        if (isCompactionMetaBlock(block)) {
          const card = compactionFromBlock({
            text: block.text,
            compaction: block.compaction,
          })
          updateAssistant(appendCompaction(ensureAssistant(), card))
          break
        }
        if (!block.err && isSwitchNote(block.text)) break
        let legacy = noticeFromLegacyMeta(block.text, block.err)
        if (legacy) {
          if (legacy.kind === 'llm-retry') {
            if (lastLegacyRetryKey) legacy = { ...legacy, key: lastLegacyRetryKey }
            else lastLegacyRetryKey = legacy.key
          } else if (legacy.kind !== 'llm-retry-recovered' && legacy.kind !== 'llm-retry-failed') {
            lastLegacyRetryKey = null
          }
          updateAssistant(appendNotice(ensureAssistant(), legacy))
        }
        break
      }
      case 'tool': {
        finishThinking()
        const msg = ensureAssistant()
        const failed = block.status === 'err'
        const description = block.intent || (failed ? block.output || '工具调用失败' : '')
        const status = block.status === 'run' ? 'running' : failed ? 'error' : 'done'
        const beat = block.thinking
          ? {
              thinking: block.thinking,
              ...(block.thinkingMs !== undefined ? { thinkingMs: block.thinkingMs } : {}),
            }
          : undefined
        // run→done 成对时合并，避免历史回放出现「空结果」重复卡
        if (block.status !== 'run') {
          const last = msg.tools[msg.tools.length - 1]
          if (last && last.name === block.name && last.status === 'running') {
            last.status = status
            last.description = description || last.description
            last.args = block.note || last.args
            last.result = block.output?.slice(0, 4000) || last.result
            if (block.hooks?.length) last.hooks = block.hooks
            if (block.diff) last.diff = block.diff
            if (block.diffTruncated) last.diffTruncated = true
            if (beat && last.thinking === undefined) Object.assign(last, beat)
            break
          }
        }
        const tool: ToolCard = {
          id: crypto.randomUUID(),
          name: block.name,
          description,
          status,
          args: block.note || '',
          result: block.output?.slice(0, 4000) || '',
          ...(block.diff ? { diff: block.diff } : {}),
          ...(block.diffTruncated ? { diffTruncated: true } : {}),
          ...(block.hooks?.length ? { hooks: block.hooks } : {}),
          ...(block.durationMs !== undefined ? { durationMs: block.durationMs } : {}),
          ...(beat ?? {}),
        }
        msg.tools = [...msg.tools, tool]
        updateAssistant(appendTool(msg, tool.id))
        break
      }
      default:
        break
    }
  }
  finishThinking()
  return out
}
