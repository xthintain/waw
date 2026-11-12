// 服务端 UI 消息块：与前端 assistant-blocks 同序语义，供 memory 落盘。
import { randomUUID } from 'node:crypto'
import type {
  CallToolResult,
  SessionAssistantBlock,
  SessionMessage,
  SessionToolRun,
} from '@desktop/shared-types'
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

/**
 * 残留草稿收敛：服务端已无活跃 run 时，把 `in-progress:*` 草稿里仍为 streaming 的 thinking
 * 与仍为 running 的工具块定稿。否则重启/异常终止遗留的草稿会被 memory_sync 原样下发，
 * 前端按 `status=streaming` 继续计时，出现「异常停止后思考仍在计时」。
 */
export function finalizeStaleInProgress(messages: SessionMessage[]): SessionMessage[] {
  let changed = false
  const out = messages.map((m) => {
    if (m.role !== 'assistant' || !m.id.startsWith('in-progress:')) return m
    const blocks = closeStaleBlocks(m.blocks ?? [])
    if (blocks.length === 0) return m
    changed = true
    return { ...m, blocks, text: m.text || textFromUiBlocks(blocks) }
  })
  return changed ? out : messages
}

/**
 * 关闭残留块但不伪造结束时间：思考块只改状态为 done（`finishedAt` 保持空，前端显示「已结束」），
 * 工具块按「随对话结束而终止」收尾。若沿用 finalizeUiBlocks 会写入 finishedAt=now，
 * 让数天前的残留草稿显示成「思考 243621.1s」这类无意义耗时。
 */
function closeStaleBlocks(blocks: SessionAssistantBlock[]): SessionAssistantBlock[] {
  return sanitizeUiBlocks(
    finishRunningTools(
      blocks.map((b) =>
        b.kind === 'thinking' && b.status === 'streaming' ? { ...b, status: 'done' as const } : b,
      ),
    ),
  )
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
  // 纯空白分片不新开块：上游 reasoning 有时只给换行，开块会留下展开后空白的「思考 12ms」。
  if (!chunk.trim()) return next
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

/**
 * 撤掉失败那次模型请求已经推送的内容（重试前）。按字符数从末尾回撤，正文与思考
 * 各自独立：它们可能交错到达，但失败尝试的输出一定是同类型的最后一段。
 */
export function retractUiBlocks(
  blocks: SessionAssistantBlock[],
  drop: { text?: number; thinking?: number },
): SessionAssistantBlock[] {
  let textLeft = Math.max(0, drop.text ?? 0)
  let thinkLeft = Math.max(0, drop.thinking ?? 0)
  if (textLeft === 0 && thinkLeft === 0) return blocks
  const out = [...blocks]
  for (let i = out.length - 1; i >= 0 && (textLeft > 0 || thinkLeft > 0); i -= 1) {
    const b = out[i]!
    if (b.kind === 'text' && textLeft > 0) {
      if (b.text.length <= textLeft) {
        textLeft -= b.text.length
        out.splice(i, 1)
      } else {
        out[i] = { kind: 'text' as const, text: b.text.slice(0, b.text.length - textLeft) }
        textLeft = 0
      }
    } else if (b.kind === 'thinking' && thinkLeft > 0) {
      if (b.text.length <= thinkLeft) {
        thinkLeft -= b.text.length
        out.splice(i, 1)
      } else {
        out[i] = { ...b, text: b.text.slice(0, b.text.length - thinkLeft) }
        thinkLeft = 0
      }
    }
  }
  return sanitizeUiBlocks(out)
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
