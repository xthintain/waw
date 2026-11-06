import { memo } from 'react'
import type { ChatMessage } from '../types'
import { UiSlot } from '../plugin/UiSlot'
import { MarkdownBody } from './MarkdownBody'
import { FileChangesCard } from './FileChangesCard'
import { ThinkBatchList } from './ThinkBatch'
import { ToolBatchList } from './ToolBatch'

/**
 * Memoised: the transcript re-renders whenever follow/FAB state changes (and
 * once per token while streaming). Historical messages keep the same object and
 * `streaming=false`, so their markdown/tool trees must not be rebuilt just
 * because the list around them re-rendered.
 */
export const ResponseCard = memo(function ResponseCard({
  message,
  streaming,
}: {
  message: ChatMessage
  streaming?: boolean
}) {
  const hasThinking = (message.thinking?.length ?? 0) > 0
  const hasTools = message.tools.length > 0
  const hasChanges = (message.changes?.length ?? 0) > 0
  const hasText = Boolean(message.text)
  if (!hasThinking && !hasTools && !hasChanges && !hasText) {
    if (streaming) {
      return (
        <UiSlot id="response">
          <article className="response" data-streaming="1">
            <UiSlot id="response.body">
              <div className="response-body" data-empty="1">
                <span className="stream-caret" aria-hidden>
                  ▋
                </span>
              </div>
            </UiSlot>
          </article>
        </UiSlot>
      )
    }
    return null
  }
  return (
    <UiSlot id="response">
      <article className="response" data-streaming={streaming ? '1' : undefined}>
        {hasThinking ? (
          <UiSlot id="response.thinking">
            <UiSlot id="thinking.batch">
              <ThinkBatchList parts={message.thinking} />
            </UiSlot>
          </UiSlot>
        ) : null}
        {hasTools ? (
          <UiSlot id="response.tools">
            <ToolBatchList tools={message.tools} />
          </UiSlot>
        ) : null}
        {hasChanges ? (
          <UiSlot id="response.changes">
            <FileChangesCard changes={message.changes ?? []} />
          </UiSlot>
        ) : null}
        {hasText || streaming ? (
          <UiSlot id="response.body">
            <div className="response-body" data-empty={!hasText ? '1' : undefined}>
              <div className="response-body-rail" aria-hidden />
              <div className="response-body-main">
                {hasText ? (
                  <UiSlot id="response.markdown">
                    <MarkdownBody text={message.text} streaming={streaming} />
                  </UiSlot>
                ) : null}
                {streaming ? (
                  <span className="stream-caret" aria-hidden>
                    ▋
                  </span>
                ) : null}
              </div>
            </div>
          </UiSlot>
        ) : null}
      </article>
    </UiSlot>
  )
})
