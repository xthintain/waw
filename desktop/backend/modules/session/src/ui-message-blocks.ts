// 服务端 UI 消息块：与前端 assistant-blocks 同序语义，供 memory 落盘。
import { randomUUID } from 'node:crypto'
import type { CallToolResult, SessionAssistantBlock, SessionToolRun } from '@desktop/shared-types'
import { sanitizeUiBlocks, trimTrailingPartialToolJson } from '@desktop/agent/tool-output-sanitize'
import { normalizeAssistantMarkdown } from '@desktop/agent/normalize-assistant-markdown'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('ui-message-blocks', 'run', 'basic')

export function textFromUiBlocks(blocks: SessionAssistantBlock[]): string {
  return blocks
    .filter((b): b is Extract<SessionAssistantBlock, { kind: 'text' }> => b.kind === 'text')
    .map((b) => b.text)
    .join('')
}

export function finishOpenThinking(blocks: SessionAssistantBlock[]): SessionAssistantBlock[] {
  const now = Date.now()
  return blocks.map((b) =>
    b.kind === 'thinking' && b.status === 'streaming'
      ? { ...b, status: 'done' as const, finishedAt: b.finishedAt ?? now }
      : b,
  )
}

/** 收尾仍处于 running 的工具块：run 结束/中断时 tool_result 可能未送达，统一标为中断（error）。 */
function finishRunningTools(blocks: SessionAssistantBlock[]): SessionAssistantBlock[] {
  return blocks.map((b) =>
    b.kind === 'tool' && b.run.status === 'running'
      ? {
          kind: 'tool' as const,
          run: {
            ...b.run,
            status: 'error' as const,
            result: {
              content: [{ type: 'text', text: '[工具调用已随对话结束/中断而终止，未返回结果]' }],
              isError: true,
            },
            finishedAt: Date.now(),
          },
        }
      : b,
  )
}

export function finalizeUiBlocks(blocks: SessionAssistantBlock[]): SessionAssistantBlock[] {
  log.debug({ blocksIn: blocks.length, event: 'ui_blocks.finalize' }, 'finalize ui blocks')
  const out = sanitizeUiBlocks(
    finishRunningTools(finishOpenThinking(blocks)).map((b) =>
      b.kind === 'text' ? { kind: 'text' as const, text: normalizeAssistantMarkdown(b.text) } : b,
    ),
  )
  log.debug({ blocksOut: out.length, event: 'ui_blocks.finalized' }, 'ui blocks finalized')
  return out
}

export function appendUiThinking(
  blocks: SessionAssistantBlock[],
  chunk: string,
): SessionAssistantBlock[] {
  if (!chunk) return blocks
  const next = finishOpenThinkingExceptLastStreaming([...blocks])
  const last = next[next.length - 1]
  if (last?.kind === 'thinking' && last.status === 'streaming') {
    next[next.length - 1] = { ...last, text: last.text + chunk }
    return sanitizeUiBlocks(next)
  }
  next.push({
    kind: 'thinking',
    id: randomUUID(),
    text: chunk,
    status: 'streaming',
    startedAt: Date.now(),
  })
  return sanitizeUiBlocks(next)
}

/** 仅关闭非末尾的 streaming thinking（保留当前开放块） */
function finishOpenThinkingExceptLastStreaming(
  blocks: SessionAssistantBlock[],
): SessionAssistantBlock[] {
  const lastIdx = blocks.length - 1
  const now = Date.now()
  return blocks.map((b, i) => {
    if (b.kind !== 'thinking' || b.status !== 'streaming') return b
    if (i === lastIdx) return b
    return { ...b, status: 'done' as const, finishedAt: b.finishedAt ?? now }
  })
}

export function appendUiToken(
  blocks: SessionAssistantBlock[],
  chunk: string,
): SessionAssistantBlock[] {
  if (!chunk) return blocks
  const closed = finishOpenThinking(blocks)
  const next = [...closed]
  const last = next[next.length - 1]
  if (last?.kind === 'text') {
    next[next.length - 1] = { kind: 'text' as const, text: last.text + chunk }
  } else {
    next.push({ kind: 'text' as const, text: chunk })
  }
  return sanitizeUiBlocks(next)
}

function createUiToolRun(callId: string, tool: string, args: unknown): SessionToolRun {
  return { callId, tool, args, status: 'running', startedAt: Date.now() }
}

function finishUiToolRun(run: SessionToolRun, result: CallToolResult): SessionToolRun {
  return {
    ...run,
    status: result.isError ? 'error' : 'success',
    result,
    finishedAt: Date.now(),
  }
}

export function appendUiToolCall(
  blocks: SessionAssistantBlock[],
  callId: string,
  tool: string,
  args: unknown,
): SessionAssistantBlock[] {
  const closed = finishOpenThinking(blocks)
  const next = [...closed]
  const last = next[next.length - 1]
  if (last?.kind === 'text') {
    next[next.length - 1] = {
      kind: 'text' as const,
      text: trimTrailingPartialToolJson(last.text),
    }
  }
  return sanitizeUiBlocks([
    ...next,
    { kind: 'tool' as const, run: createUiToolRun(callId, tool, args) },
  ])
}

export function finishUiTool(
  blocks: SessionAssistantBlock[],
  callId: string,
  result: CallToolResult,
): SessionAssistantBlock[] {
  const updated = blocks.map((b) =>
    b.kind === 'tool' && b.run.callId === callId
      ? ({
          kind: 'tool' as const,
          run: finishUiToolRun(b.run, result),
        } satisfies SessionAssistantBlock)
      : b,
  )
  return sanitizeUiBlocks(updated)
}
