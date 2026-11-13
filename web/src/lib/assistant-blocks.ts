import type { CallToolResult, SessionAssistantBlock, SessionMessage } from '@waw/shared-types'
import { createToolRun, finishToolRun, type ToolRun } from './tool-run'
import { stripToolJsonArtifacts, trimTrailingPartialToolJson } from './tool-output-sanitize'
import type { AssistantWorkflowResultBlock } from './workflow-result-block'

export type { AssistantWorkflowResultBlock } from './workflow-result-block'

export type AssistantThinkingBlock = {
  kind: 'thinking'
  id: string
  text: string
  status: 'streaming' | 'done'
  startedAt: number
  finishedAt?: number
}

export type AssistantBlock =
  | { kind: 'text'; text: string }
  | { kind: 'tool'; run: ToolRun }
  | AssistantThinkingBlock
  | AssistantWorkflowResultBlock

/** SessionMessage.blocks → 前端渲染块（结构一致，直接复用）。 */
export function sessionBlocksToAssistantBlocks(blocks: SessionAssistantBlock[]): AssistantBlock[] {
  return blocks as AssistantBlock[]
}

const LEGACY_TOOL_LINE = /^🔧\s+(\w+)\((.*)\)\s*$/

/**
 * 从旧版 assistantUi 文本（含 🔧 / → 行）解析为结构化块，兼容历史会话。
 */
export function parseLegacyAssistantText(text: string): AssistantBlock[] {
  const lines = text.split('\n')
  const blocks: AssistantBlock[] = []
  let textBuf = ''

  const flushText = (): void => {
    if (textBuf) {
      blocks.push({ kind: 'text', text: textBuf })
    }
    textBuf = ''
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const toolMatch = line.match(LEGACY_TOOL_LINE)
    if (toolMatch) {
      flushText()
      const tool = toolMatch[1]!
      let args: unknown = {}
      try {
        args = JSON.parse(toolMatch[2] || '{}')
      } catch {
        args = { raw: toolMatch[2] }
      }
      const callId = `legacy-${blocks.length}-${tool}`
      let run = createToolRun(callId, tool, args)
      const next = lines[i + 1]
      if (next?.startsWith('→ ')) {
        i++
        const resultText = next.slice(2)
        run = finishToolRun(run, legacyResultFromText(resultText))
      }
      blocks.push({ kind: 'tool', run })
      continue
    }
    if (line.startsWith('→ ')) {
      textBuf += (textBuf ? '\n' : '') + line
      continue
    }
    textBuf += (textBuf ? '\n' : '') + line
  }
  flushText()
  return blocks
}

function legacyResultFromText(resultText: string): CallToolResult {
  return {
    content: [{ type: 'text', text: resultText }],
    isError: resultText.startsWith('⚠'),
  }
}

/** memory_sync 消息 → 前端 blocks（优先结构化，回退解析 legacy 文本）。 */
export function assistantBlocksFromSession(
  m: Pick<SessionMessage, 'role' | 'text' | 'blocks'>,
): AssistantBlock[] | undefined {
  if (m.role !== 'assistant') return undefined
  if (m.blocks?.length) return sanitizeAssistantBlocks(sessionBlocksToAssistantBlocks(m.blocks))
  if (!m.text) return undefined
  if (LEGACY_TOOL_LINE.test(m.text) || m.text.includes('\n🔧 ')) {
    return sanitizeAssistantBlocks(parseLegacyAssistantText(m.text))
  }
  const cleaned = stripToolJsonArtifacts(m.text)
  if (!cleaned) return undefined
  return [{ kind: 'text', text: cleaned }]
}

export function createAssistantBlocks(): AssistantBlock[] {
  return []
}

export function textFromBlocks(blocks: AssistantBlock[]): string {
  return blocks
    .filter((b): b is Extract<AssistantBlock, { kind: 'text' }> => b.kind === 'text')
    .map((b) => b.text)
    .join('')
}

export function ensureBlocks(
  blocks: AssistantBlock[] | undefined,
  fallbackText = '',
): AssistantBlock[] {
  if (blocks?.length) return sanitizeAssistantBlocks(blocks)
  if (fallbackText) {
    return sanitizeAssistantBlocks([{ kind: 'text', text: fallbackText }])
  }
  return []
}

export function sanitizeAssistantBlocks(blocks: AssistantBlock[]): AssistantBlock[] {
  return blocks
    .map((b) =>
      b.kind === 'text' ? { kind: 'text' as const, text: stripToolJsonArtifacts(b.text) } : b,
    )
    .filter((b) => {
      if (b.kind === 'text') return b.text.length > 0
      // 与服务端 sanitizeUiBlocks 对齐：只有空白字符的思考分片不保留，避免空思考块。
      if (b.kind === 'thinking') return b.text.trim().length > 0
      return true
    })
}

export function finishOpenThinking(blocks: AssistantBlock[]): AssistantBlock[] {
  const now = Date.now()
  return blocks.map((b) =>
    b.kind === 'thinking' && b.status === 'streaming'
      ? { ...b, status: 'done' as const, finishedAt: b.finishedAt ?? now }
      : b,
  )
}

/** 对话结束/中断：同一轮收尾思考块与未返回的工具卡，不分开计时。 */
export function finalizeTurnBlocks(blocks: AssistantBlock[]): AssistantBlock[] {
  return finishRunningTools(finishOpenThinking(blocks))
}

/**
 * 残留草稿收敛：服务端已无活跃 run 时加载到的 in-progress 草稿。
 * 只把 streaming 思考块状态置为 done（**不写 finishedAt**），running 工具块按中断收尾。
 * 若写成 finishedAt=now，数天前的残留草稿会显示成「思考 243621.1s」这种无意义耗时。
 */
export function closeStaleTurnBlocks(blocks: AssistantBlock[]): AssistantBlock[] {
  return finishRunningTools(
    blocks.map((b) =>
      b.kind === 'thinking' && b.status === 'streaming' ? { ...b, status: 'done' as const } : b,
    ),
  )
}

/**
 * 对话结束/中断时收尾所有仍未返回结果的工具块：
 * 后台 shell 可能已结束，但 tool_result 未送达导致工具卡停留在 running。
 * 统一标记为「已中断」，避免工具卡永久显示「运行中」。
 */
export function finishRunningTools(blocks: AssistantBlock[]): AssistantBlock[] {
  return blocks.map((b) =>
    b.kind === 'tool' && b.run.status === 'running'
      ? {
          kind: 'tool' as const,
          run: finishToolRun(b.run, {
            content: [{ type: 'text', text: '[工具调用已随对话结束/中断而终止，未返回结果]' }],
            isError: true,
          }),
        }
      : b,
  )
}

export function appendAssistantThinking(blocks: AssistantBlock[], chunk: string): AssistantBlock[] {
  if (!chunk) return blocks
  const next = [...blocks]
  const last = next[next.length - 1]
  if (last?.kind === 'thinking' && last.status === 'streaming') {
    next[next.length - 1] = { ...last, text: last.text + chunk }
    return sanitizeAssistantBlocks(next)
  }
  const closed = finishOpenThinking(next)
  // 纯空白分片不新开思考块（与服务端一致），否则会出现展开后空白的「思考 XXms」。
  if (!chunk.trim()) return sanitizeAssistantBlocks(closed)
  closed.push({
    kind: 'thinking',
    id: `think-${Date.now()}-${closed.length}`,
    text: chunk,
    status: 'streaming',
    startedAt: Date.now(),
  })
  return sanitizeAssistantBlocks(closed)
}

export function appendAssistantToken(blocks: AssistantBlock[], chunk: string): AssistantBlock[] {
  if (!chunk) return blocks
  const next = finishOpenThinking([...blocks])
  const last = next[next.length - 1]
  if (last?.kind === 'text') {
    next[next.length - 1] = { kind: 'text', text: last.text + chunk }
  } else {
    next.push({ kind: 'text', text: chunk })
  }
  return sanitizeAssistantBlocks(next)
}

/**
 * 撤掉一次失败模型请求已经渲染的内容（服务端重试前发 retract）。
 *
 * 按字符数从末尾回撤，正文与思考各自独立：失败尝试的输出一定是同类型里最后
 * 的一段。客户端块是 sanitize 过的，所以服务端按同样 sanitize 后的长度计数。
 */
export function retractAssistantOutput(
  blocks: AssistantBlock[],
  drop: { text?: number; thinking?: number },
): AssistantBlock[] {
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
        out[i] = { kind: 'text', text: b.text.slice(0, b.text.length - textLeft) }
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
  return sanitizeAssistantBlocks(out)
}

export function appendAssistantToolCall(
  blocks: AssistantBlock[],
  callId: string,
  tool: string,
  args: unknown,
): AssistantBlock[] {
  const next = finishOpenThinking([...blocks])
  const last = next[next.length - 1]
  if (last?.kind === 'text') {
    next[next.length - 1] = {
      kind: 'text',
      text: trimTrailingPartialToolJson(last.text),
    }
  }
  return sanitizeAssistantBlocks([
    ...next,
    { kind: 'tool', run: createToolRun(callId, tool, args) },
  ])
}

export function finishAssistantTool(
  blocks: AssistantBlock[],
  callId: string,
  result: CallToolResult,
): AssistantBlock[] {
  const updated: AssistantBlock[] = blocks.map((b) =>
    b.kind === 'tool' && b.run.callId === callId
      ? { kind: 'tool' as const, run: finishToolRun(b.run, result) }
      : b,
  )
  return sanitizeAssistantBlocks(updated)
}

/** 当前仍在流式写入的思考块。 */
export function activeStreamingThinking(
  blocks: AssistantBlock[],
): AssistantThinkingBlock | undefined {
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i]
    if (b?.kind === 'thinking' && b.status === 'streaming') return b
  }
  return undefined
}
