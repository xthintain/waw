import type { SessionRunInfo } from '../local/history.js'
import type { LlmMessage } from '@waw/llm-compat'

import type { StreamBlock } from '../ui-state/model.js'

export const CONTINUE_HINT = '[系统] 上次生成被中断，请基于已有上下文继续完成回答。'

/** The message an `error` event carries, whether or not the throw was an Error. */
export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** The text of a user message, whether it is a string or (vision) content parts. */
export function userText(message: LlmMessage): string {
  if (message.role !== 'user') return ''
  const content = message.content
  if (typeof content === 'string') return content
  return content
    .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
    .map((part) => part.text)
    .join('\n')
}

/**
 * Does this stored transcript end in a turn that never finished?
 *
 * The runner's `close` divider is streamed but never persisted, so the blocks
 * alone cannot answer this — the session header's `run` record is what says
 * whether the last turn completed. Kept as a named predicate because `resume`
 * and the session loader must agree on the same three resumable states.
 */
export function resumableStatus(
  status: SessionRunInfo['status'] | undefined,
): status is 'running' | 'awaiting_hitl' | 'interrupted' {
  return status === 'running' || status === 'awaiting_hitl' || status === 'interrupted'
}

/** Replace the text of a user message while keeping non-text content parts (e.g. images). */
export function replaceUserMessageText(message: LlmMessage, text: string): LlmMessage {
  if (message.role !== 'user') return message
  if (typeof message.content === 'string') return { ...message, content: text }
  let replaced = false
  const nextParts: typeof message.content = []
  for (const part of message.content) {
    if (part.type === 'text') {
      if (!replaced) {
        nextParts.push({ type: 'text', text })
        replaced = true
      }
      continue
    }
    nextParts.push(part)
  }
  if (!replaced) nextParts.push({ type: 'text', text })
  return { ...message, content: nextParts }
}

/**
 * History up to and including the Nth user turn from the end (0-based).
 * Optionally replaces that turn's text while keeping non-text content parts.
 */
export function trimToUserTurnFromEnd(
  messages: LlmMessage[],
  fromEnd: number,
  newText?: string,
): LlmMessage[] | null {
  if (!Number.isInteger(fromEnd) || fromEnd < 0) return null
  let seen = 0
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i]
    if (msg?.role !== 'user') continue
    if (seen === fromEnd) {
      const sliced = messages.slice(0, i + 1)
      if (newText !== undefined) {
        sliced[i] = replaceUserMessageText(msg, newText)
      }
      return sliced
    }
    seen += 1
  }
  return null
}

/** History up to and including the last user turn — what regenerate re-runs. */
export function trimToLastUserTurn(messages: LlmMessage[]): LlmMessage[] | null {
  return trimToUserTurnFromEnd(messages, 0)
}

/**
 * Transcript up to and including the Nth user block from the end (0-based).
 * Optionally replaces that block's text while preserving its attachments.
 */
export function trimBlocksToUserTurnFromEnd(
  blocks: StreamBlock[],
  fromEnd: number,
  newText?: string,
): StreamBlock[] {
  if (!Number.isInteger(fromEnd) || fromEnd < 0) return []
  let seen = 0
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const block = blocks[i]
    if (block?.kind !== 'user') continue
    if (seen === fromEnd) {
      const sliced = blocks.slice(0, i + 1)
      if (newText !== undefined) {
        sliced[i] = { ...block, text: newText }
      }
      return sliced
    }
    seen += 1
  }
  return []
}

/** Transcript up to and including the last user block, so a re-run does not duplicate it. */
export function trimBlocksToLastUserTurn(blocks: StreamBlock[]): StreamBlock[] {
  return trimBlocksToUserTurnFromEnd(blocks, 0)
}
