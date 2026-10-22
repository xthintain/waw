import type { ChatMessage } from '../types'
import { MarkdownBody } from './MarkdownBody'
import { ThinkBatchList } from './ThinkBatch'
import { ToolBatchList } from './ToolBatch'

export function ResponseCard({
  message,
  streaming,
}: {
  message: ChatMessage
  streaming?: boolean
}) {
  const hasThinking = (message.thinking?.length ?? 0) > 0
  const hasTools = message.tools.length > 0
  const hasText = Boolean(message.text)
  if (!hasThinking && !hasTools && !hasText) {
    if (streaming) {
      return (
        <article className="response" data-streaming="1">
          <div className="response-body" data-empty="1">
            <span className="stream-caret" aria-hidden>
              ▋
            </span>
          </div>
        </article>
      )
    }
    return null
  }
  return (
    <article className="response" data-streaming={streaming ? '1' : undefined}>
      {hasThinking ? <ThinkBatchList parts={message.thinking} /> : null}
      {hasTools ? <ToolBatchList tools={message.tools} /> : null}
      {hasText || streaming ? (
        <div className="response-body" data-empty={!hasText ? '1' : undefined}>
          <div className="response-body-rail" aria-hidden />
          <div className="response-body-main">
            {hasText ? <MarkdownBody text={message.text} streaming={streaming} /> : null}
            {streaming ? (
              <span className="stream-caret" aria-hidden>
                ▋
              </span>
            ) : null}
          </div>
        </div>
      ) : null}
    </article>
  )
}
