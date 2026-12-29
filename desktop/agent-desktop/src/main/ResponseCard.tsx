import { memo, useMemo } from 'react'
import type { ChatMessage } from '../types'
import { responseGroups } from '../lib/response-segments'
import { UiSlot } from '../plugin/UiSlot'
import { MarkdownBody } from './MarkdownBody'
import { CompactionCard } from './CompactionCard'
import { FileChangesCard } from './FileChangesCard'
import { NoticeCard } from './NoticeCard'
import { NoticeChip } from './NoticeChip'
import { RetryCard } from './RetryCard'
import { ThinkBatchList } from './ThinkBatch'
import { normalizeThinkingText } from './ThinkingBlock'
import { ToolBatchList } from './ToolBatch'

/**
 * Memoised: the transcript re-renders whenever follow/FAB state changes (and
 * once per token while streaming). Historical messages keep the same object and
 * `streaming=false`, so their markdown/tool trees must not be rebuilt just
 * because the list around them re-rendered.
 *
 * 正文 / 工具 / 改动按 `message.segments` 的到达顺序渲染：连续工具一栏，正文
 * 出现即断开。没有时间线的旧消息由 `responseGroups` 退回固定顺序。
 */
export const ResponseCard = memo(function ResponseCard({
  message,
  streaming,
}: {
  message: ChatMessage
  streaming?: boolean
}) {
  const hasThinking = (message.thinking?.length ?? 0) > 0
  const suppressedThinking = useMemo(() => {
    if (!hasThinking) return undefined
    const parts = message.thinking ?? []
    const seen = new Set<string>()
    const nonEmpty: string[] = []
    for (const part of parts) {
      const norm = normalizeThinkingText(part.text)
      if (!norm) continue
      seen.add(norm)
      nonEmpty.push(part.text)
    }
    if (nonEmpty.length > 0) {
      const joined = normalizeThinkingText(nonEmpty.join(' '))
      if (joined) seen.add(joined)
    }
    return seen.size > 0 ? seen : undefined
  }, [hasThinking, message.thinking])
  const groups = responseGroups(message)
  if (!hasThinking && groups.length === 0) {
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
  const lastIndex = groups.length - 1
  // 工具在跑、正文已经提交时，光标仍留在最下面：沿用原来的空正文尾巴。
  const caretAfterGroups = Boolean(streaming) && groups[lastIndex]?.kind !== 'text'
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
        {groups.map((group, index) => {
          if (group.kind === 'tools') {
            return (
              <UiSlot key={group.key} id="response.tools">
                <ToolBatchList tools={group.tools} suppressedThinking={suppressedThinking} />
              </UiSlot>
            )
          }
          if (group.kind === 'compaction') {
            return (
              <UiSlot key={group.key} id="response.compaction">
                <CompactionCard compaction={group.compaction} />
              </UiSlot>
            )
          }
          if (group.kind === 'changes') {
            return (
              <UiSlot key={group.key} id="response.changes">
                <FileChangesCard changes={message.changes ?? []} />
              </UiSlot>
            )
          }
          if (group.kind === 'notice') {
            const notice = group.notice
            const retryFamily =
              notice.kind === 'llm-retry' ||
              notice.kind === 'llm-retry-recovered' ||
              notice.kind === 'llm-retry-failed'
            return (
              <UiSlot key={group.key} id="response.notice">
                {retryFamily ? (
                  <RetryCard notice={notice} />
                ) : notice.severity === 'info' ? (
                  <NoticeChip notice={notice} />
                ) : (
                  <NoticeCard notice={notice} />
                )}
              </UiSlot>
            )
          }
          // Only the newest prose run can still be growing; earlier runs are
          // settled and must render their mermaid/blocks immediately.
          const live = Boolean(streaming) && index === lastIndex
          return (
            <UiSlot key={group.key} id="response.body">
              <div className="response-body" data-live={live ? '1' : undefined}>
                <div className="response-body-rail" aria-hidden />
                <div className="response-body-main">
                  <UiSlot id="response.markdown">
                    <MarkdownBody text={group.text} streaming={live} />
                  </UiSlot>
                  {live ? (
                    <span className="stream-caret" aria-hidden>
                      ▋
                    </span>
                  ) : null}
                </div>
              </div>
            </UiSlot>
          )
        })}
        {caretAfterGroups ? (
          <UiSlot id="response.body">
            <div className="response-body" data-empty="1">
              <span className="stream-caret" aria-hidden>
                ▋
              </span>
            </div>
          </UiSlot>
        ) : null}
      </article>
    </UiSlot>
  )
})
