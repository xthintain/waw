import { memo } from 'react'
import { MarkdownBody } from '../MarkdownBody'
import { ToolExecutionCard } from '../ToolExecutionCard'
import { SubagentCard } from './SubagentCard'
import { ThinkingBlock } from './ThinkingBlock'
import { WorkflowResultCard } from './WorkflowResultCard'
import type { AssistantBlock } from '../../lib/assistant-blocks'
import { isSubagentTool, parseSubagentResult } from '../../lib/subagent-result'

function lastTextIndex(blocks: AssistantBlock[]): number {
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (blocks[i]?.kind === 'text') return i
  }
  return -1
}

export const AssistantMessageBody = memo(function AssistantMessageBody({
  blocks,
  streaming,
}: {
  blocks: AssistantBlock[]
  streaming?: boolean
}) {
  if (blocks.length === 0) {
    if (streaming) {
      return <span className="animate-pulse text-gray-400">▋</span>
    }
    return <span className="text-gray-400">…</span>
  }

  const streamingTextIdx = streaming ? lastTextIndex(blocks) : -1
  const hasVisibleBody = blocks.some(
    (b) =>
      b.kind === 'text' ||
      b.kind === 'tool' ||
      b.kind === 'thinking' ||
      b.kind === 'workflow_result',
  )

  return (
    <div className="w-fit max-w-full min-w-0 space-y-1.5">
      {blocks.map((block, index) => {
        if (block.kind === 'tool') {
          // 子 agent 结果有固定 JSON 形态：能解析就给它专属卡，解析不了回落通用工具卡。
          const outcome = isSubagentTool(block.run.tool)
            ? parseSubagentResult(block.run.result)
            : null
          if (outcome) {
            return (
              <SubagentCard
                key={block.run.callId}
                run={block.run}
                outcome={outcome}
                streaming={streaming}
              />
            )
          }
          return <ToolExecutionCard key={block.run.callId} run={block.run} streaming={streaming} />
        }
        if (block.kind === 'thinking') {
          return <ThinkingBlock key={block.id} block={block} turnStreaming={Boolean(streaming)} />
        }
        if (block.kind === 'workflow_result') {
          return <WorkflowResultCard key={`wf-${block.runId}`} block={block} />
        }
        return (
          <MarkdownBody
            key={`text-${index}`}
            text={block.text}
            streaming={streaming && index === streamingTextIdx}
          />
        )
      })}
      {streaming && !hasVisibleBody ? <span className="animate-pulse text-gray-400">▋</span> : null}
      {streaming && hasVisibleBody ? <span className="animate-pulse text-gray-400">▋</span> : null}
    </div>
  )
})
