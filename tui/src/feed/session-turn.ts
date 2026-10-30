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

/** History up to and including the last user turn — what regenerate re-runs. */
export function trimToLastUserTurn(messages: LlmMessage[]): LlmMessage[] | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === 'user') return messages.slice(0, i + 1)
  }
  return null
}

/** Transcript up to and including the last user block, so a re-run does not duplicate it. */
export function trimBlocksToLastUserTurn(blocks: StreamBlock[]): StreamBlock[] {
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    if (blocks[i]?.kind === 'user') return blocks.slice(0, i + 1)
  }
  return []
}
