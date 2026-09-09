// 滚动块模型（纯逻辑，可测）：视口行管线（viewport-lines）消费的已完成块 + 截断/内存释放工具。
// grok-build 风格三要素：块模型（agent/tool/thinking/user/system）、折叠、截断上限。
import { randomUUID } from 'node:crypto'
import type {
  CallToolResult,
  HitlKind,
  SessionAssistantBlock,
  SessionMessage,
  SessionToolRun,
  ToolDefinition,
} from '@waw/shared-types'

/** 展开视图保留 head/tail 行数（中间折叠，防大输出拖垮渲染与内存） */
export const OUTPUT_HEAD_LINES = 20
export const OUTPUT_TAIL_LINES = 20
/** 折叠预览行数（仅显示尾部） */
export const OUTPUT_PREVIEW_LINES = 6
/** 工具输出在 store 内的字符上限（超出 head+tail 截断） */
export const MAX_OUTPUT_CHARS = 200_000
/** 工具块产出后超过该数量新块，即释放其输出正文（终端 scrollback 已可回看） */
export const OUTPUT_RELEASE_AFTER = 200

export interface BaseBlock {
  id: string
  ts: number
  /** 与前一个块都是工具块时渲染分割线（用户设定：工具调用之间明确分割线） */
  separatorBefore?: boolean
}

export interface UserBlock extends BaseBlock {
  kind: 'user'
  text: string
}
export interface AgentBlock extends BaseBlock {
  kind: 'agent'
  text: string
}
export interface ThinkingBlock extends BaseBlock {
  kind: 'thinking'
  text: string
}
export interface ToolBlock extends BaseBlock {
  kind: 'tool'
  tool: string
  /** 工具目录 description（grok 风格头部展示，用户核心诉求） */
  description?: string
  /** 参数摘要（command/query 等首个有效字段，截断 80 字符） */
  summary?: string
  /** 工具源插件（ToolDefinition.pluginId；内置工具无） */
  pluginId?: string
  /** 工具源插件名（ToolDefinition.pluginName；内置工具无） */
  pluginName?: string
  status: 'running' | 'ok' | 'error'
  startedAt: number
  elapsedMs?: number
  output?: string
  outputTotalLines?: number
  /** 输出正文已释放（内存优化；终端 scrollback 仍可回看） */
  outputReleased?: boolean
  expanded: boolean
}
export interface HitlBlock extends BaseBlock {
  kind: 'hitl'
  prompt: string
  hitlKind: string
  command?: string
  answer?: string
}
export interface SystemBlock extends BaseBlock {
  kind: 'system'
  text: string
  level: 'info' | 'error'
}

export type Block = UserBlock | AgentBlock | ThinkingBlock | ToolBlock | HitlBlock | SystemBlock

/** 运行中工具（动态区渲染，完成时移入 finalized） */
export type ActiveTool = ToolBlock

export interface ActiveHitl {
  callId: string
  prompt: string
  kind: HitlKind
  command?: string
  /** shell 黑名单命中规则名（shell_approval 且命中时存在） */
  matchedRule?: string
}

/** 审批来源行标签：kind → 固定来源名（事件无 tool/plugin 字段，不显示插件名——计划约定） */
export function sourceLabel(kind: HitlKind): string | undefined {
  return kind === 'shell_approval' ? 'shell::exec' : undefined
}

export function nextBlockId(): string {
  return randomUUID()
}

/** 行级截断：保留 head+tail，中间以省略行标注（返回截断后文本与原总行数） */
export function truncateLines(
  text: string,
  head: number,
  tail: number,
): { text: string; totalLines: number; truncated: boolean } {
  const lines = text.split('\n')
  const totalLines = lines.length
  if (totalLines <= head + tail + 1) {
    return { text, totalLines, truncated: false }
  }
  const kept = [
    ...lines.slice(0, head),
    `⋯ +${totalLines - head - tail} lines (collapsed)`,
    ...lines.slice(-tail),
  ].join('\n')
  return { text: kept, totalLines, truncated: true }
}

/** 工具块展示输出：展开 = head+tail 截断；折叠 = 尾部预览 */
export function toolDisplayOutput(block: ToolBlock, expanded: boolean): string {
  const raw = block.output ?? ''
  if (block.outputReleased) {
    return '⋯ output released (full text in the session JSONL)'
  }
  if (!raw) return ''
  if (expanded) {
    return truncateLines(raw, OUTPUT_HEAD_LINES, OUTPUT_TAIL_LINES).text
  }
  return truncateLines(raw, 0, OUTPUT_PREVIEW_LINES).text
}

/** 参数摘要：常见字段取首个有效值（grok 的 "Ran 6 commands" 简化版） */
const SUMMARY_ARG_KEYS = [
  'command',
  'cmd',
  'query',
  'path',
  'file_path',
  'url',
  'pattern',
  'objective',
  'name',
  'title',
  'input',
] as const

export function toolSummary(_tool: string, args: unknown): string | undefined {
  if (!args || typeof args !== 'object') return undefined
  const a = args as Record<string, unknown>
  for (const key of SUMMARY_ARG_KEYS) {
    const v = a[key]
    if (typeof v === 'string' && v.trim()) {
      const oneLine = v.replace(/\r?\n/g, ' ').trim()
      return oneLine.length > 80 ? `${oneLine.slice(0, 80)}…` : oneLine
    }
  }
  return undefined
}

/** 工具目录 → description（GET /tools 的 ToolDefinition.description） */
export function resolveToolDescription(
  catalog: Record<string, ToolDefinition>,
  name: string,
): string | undefined {
  return catalog[name]?.description
}

/** 工具目录 → 源插件（ToolDefinition.pluginId/pluginName；内置工具/未知源 → undefined） */
export function resolveToolSource(
  catalog: Record<string, ToolDefinition>,
  name: string,
): { pluginId?: string; pluginName?: string } | undefined {
  const def = catalog[name]
  if (!def?.pluginId && !def?.pluginName) return undefined
  return { pluginId: def.pluginId, pluginName: def.pluginName }
}

/** CallToolResult → 纯文本（content 拼接 + 字符上限） */
export function toolResultText(result: CallToolResult): string {
  const parts = result.content.map((c) => (c.type === 'text' ? c.text : JSON.stringify(c.json)))
  let text = parts.join('\n')
  if (text.length > MAX_OUTPUT_CHARS) {
    const head = text.slice(0, MAX_OUTPUT_CHARS / 2)
    const tail = text.slice(-MAX_OUTPUT_CHARS / 2)
    text = `${head}\n⋯ +${text.length - MAX_OUTPUT_CHARS} chars (collapsed)\n${tail}`
  }
  return text
}

/** 内存释放：把窗口外旧工具块的输出正文置空（已推入终端 scrollback，store 只留标记） */
export function releaseOldOutputs(blocks: Block[], releasedUpTo: number): number {
  const threshold = blocks.length - OUTPUT_RELEASE_AFTER
  let i = releasedUpTo
  const end = Math.min(Math.max(threshold, 0), blocks.length)
  for (; i < end; i += 1) {
    const b = blocks[i]
    if (b && b.kind === 'tool' && b.output) {
      b.output = undefined
      b.outputReleased = true
    }
  }
  return Math.max(releasedUpTo, end)
}

function toolBlockFromRun(
  run: SessionToolRun,
  catalog: Record<string, ToolDefinition> | undefined,
): ToolBlock {
  const source = catalog ? resolveToolSource(catalog, run.tool) : undefined
  return {
    id: `m-${run.callId}`,
    kind: 'tool',
    ts: run.startedAt,
    tool: run.tool,
    description: catalog ? resolveToolDescription(catalog, run.tool) : undefined,
    summary: toolSummary(run.tool, run.args),
    pluginId: source?.pluginId,
    pluginName: source?.pluginName,
    status: run.status === 'error' ? 'error' : 'ok',
    startedAt: run.startedAt,
    elapsedMs: run.finishedAt ? run.finishedAt - run.startedAt : undefined,
    output: run.result ? toolResultText(run.result) : undefined,
    outputTotalLines: run.result ? toolResultText(run.result).split('\n').length : undefined,
    expanded: false,
  }
}

/** memory_sync → 初始滚动块（仅冷启动 hydrate 一次；此后 TUI 自持实时块） */
export function blocksFromSessionMessages(
  messages: SessionMessage[],
  catalog?: Record<string, ToolDefinition>,
): Block[] {
  const blocks: Block[] = []
  const push = (b: Block): void => {
    const prev = blocks[blocks.length - 1]
    if (prev?.kind === 'tool' && b.kind === 'tool') b.separatorBefore = true
    blocks.push(b)
  }
  for (const m of messages) {
    const ts = Date.parse(m.createdAt) || Date.now()
    if (m.role === 'user') {
      push({ id: `m-${m.id}`, kind: 'user', ts, text: m.text })
      continue
    }
    if (m.role === 'system') {
      push({ id: `m-${m.id}`, kind: 'system', ts, text: m.text, level: 'info' })
      continue
    }
    const assistant = m.blocks ?? []
    if (assistant.length === 0) {
      if (m.text.trim()) push({ id: `m-${m.id}`, kind: 'agent', ts, text: m.text })
      continue
    }
    for (const b of assistant as SessionAssistantBlock[]) {
      if (b.kind === 'text' && b.text.trim()) {
        push({ id: `m-${m.id}-t${blocks.length}`, kind: 'agent', ts, text: b.text })
      } else if (b.kind === 'thinking' && b.text.trim()) {
        push({ id: `m-${m.id}-k${blocks.length}`, kind: 'thinking', ts, text: b.text })
      } else if (b.kind === 'tool') {
        push(toolBlockFromRun(b.run, catalog))
      }
    }
  }
  return blocks
}
