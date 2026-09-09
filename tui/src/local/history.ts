// 本地会话历史（纯逻辑，可测）：LlmMessage[] JSONL 落盘 + resume 块快照。
// 文件格式：{sessionsDir}/{id}.jsonl —— 首行 meta JSON，其后每行一条 LlmMessage。
// 单职责：存取与快照构建（不做 UI、不碰 chat-store）。
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { ToolDefinition } from '@waw/shared-types'
import type { LlmMessage } from '../agent/llm.js'
import { llmUserText } from '../agent/llm.js'
import {
  resolveToolDescription,
  resolveToolSource,
  toolResultText,
  toolSummary,
  type Block,
  type ToolBlock,
} from '../state/blocks.js'

export interface SessionMeta {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  workspaceRoot: string
  messageCount: number
}

/** 首行 meta（JSONL 头） */
interface SessionHeader {
  version: 1
  meta: SessionMeta
}

export function sessionFile(sessionsDir: string, id: string): string {
  return path.join(sessionsDir, `${id}.jsonl`)
}

/** 标题：首条 user 消息前 40 字符；空历史回退「(空会话)」 */
export function titleFromMessages(messages: LlmMessage[]): string {
  for (const m of messages) {
    if (m.role !== 'user') continue
    const text = llmUserText(m.content).replace(/\s+/g, ' ').trim()
    if (text) return text.length > 40 ? `${text.slice(0, 40)}…` : text
  }
  return '(empty session)'
}

/** 新会话 meta（不落盘；首次 save 时建文件） */
export function newSessionMeta(workspaceRoot: string, title = ''): SessionMeta {
  const now = Date.now()
  return { id: randomUUID(), title, createdAt: now, updatedAt: now, workspaceRoot, messageCount: 0 }
}

/** 全量重写会话文件（meta 行 + 每条消息一行；runner 每轮 notify 都会调，幂等） */
export function saveSession(
  sessionsDir: string,
  id: string,
  messages: LlmMessage[],
  extra: Partial<Pick<SessionMeta, 'title' | 'workspaceRoot'>> = {},
): SessionMeta {
  const prev = loadSession(sessionsDir, id)?.meta
  const now = Date.now()
  const meta: SessionMeta = {
    id,
    title: extra.title || prev?.title || titleFromMessages(messages),
    createdAt: prev?.createdAt ?? now,
    updatedAt: now,
    workspaceRoot: extra.workspaceRoot || prev?.workspaceRoot || '',
    messageCount: messages.length,
  }
  const header: SessionHeader = { version: 1, meta }
  const lines = [JSON.stringify(header), ...messages.map((m) => JSON.stringify(m))]
  mkdirSync(sessionsDir, { recursive: true })
  writeFileSync(sessionFile(sessionsDir, id), `${lines.join('\n')}\n`, 'utf8')
  return meta
}

/** 读会话：header + messages；文件缺失/损坏 → null（不抛错） */
export function loadSession(
  sessionsDir: string,
  id: string,
): { meta: SessionMeta; messages: LlmMessage[] } | null {
  const file = sessionFile(sessionsDir, id)
  if (!existsSync(file)) return null
  try {
    const raw = readFileSync(file, 'utf8').trim()
    if (!raw) return null
    const [first, ...rest] = raw.split('\n')
    const header = JSON.parse(first ?? '') as SessionHeader
    if (!header?.meta || header.version !== 1) return null
    const messages = rest
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l) as LlmMessage)
      .filter((m) => m && (m.role === 'user' || m.role === 'assistant' || m.role === 'tool'))
    return { meta: header.meta, messages }
  } catch {
    return null
  }
}

/** 列出全部会话 meta（按 updatedAt 降序；损坏文件跳过） */
export function listSessions(sessionsDir: string): SessionMeta[] {
  if (!existsSync(sessionsDir)) return []
  const metas: SessionMeta[] = []
  for (const name of readdirSync(sessionsDir)) {
    if (!name.endsWith('.jsonl')) continue
    const loaded = loadSession(sessionsDir, name.slice(0, -'.jsonl'.length))
    if (loaded) metas.push(loaded.meta)
  }
  return metas.sort((a, b) => b.updatedAt - a.updatedAt)
}

// ---------------------------------------------------------------------------
// resume 块快照：LlmMessage[] → 滚动块（与实时事件路径相同的块模型）
// ---------------------------------------------------------------------------

/** tool 消息 content（JSON 文本）→ 展示输出；解析失败退回原文 */
function toolContentToOutput(content: string): { output: string; isError: boolean } {
  try {
    const parsed = JSON.parse(content) as { content?: unknown[]; isError?: boolean }
    if (Array.isArray(parsed.content)) {
      return {
        output: toolResultText({ content: parsed.content as never }),
        isError: Boolean(parsed.isError),
      }
    }
    return { output: content, isError: false }
  } catch {
    return { output: content, isError: false }
  }
}

/** LlmMessage[] → resume 快照块（user/agent/tool；thinking 不落盘，无法恢复） */
export function blocksFromLlmMessages(
  messages: LlmMessage[],
  catalog?: Record<string, ToolDefinition>,
): Block[] {
  const blocks: Block[] = []
  const push = (b: Block): void => {
    const prev = blocks[blocks.length - 1]
    if (prev?.kind === 'tool' && b.kind === 'tool') b.separatorBefore = true
    blocks.push(b)
  }
  const ts = Date.now()
  /** callId → 待结果工具块（结果到达即封口；中断遗留由收尾处理） */
  const pendingTools = new Map<string, ToolBlock>()
  for (const m of messages) {
    if (m.role === 'user') {
      const text = llmUserText(m.content).trim()
      // 系统注入的 nudge / 排队提示不回显
      if (text && !text.startsWith('<waw:protocol>') && !text.startsWith('（系统提示）')) {
        push({ id: `m-${blocks.length}`, kind: 'user', ts, text })
      }
      continue
    }
    if (m.role === 'assistant') {
      if (m.content?.trim()) {
        push({ id: `m-${blocks.length}`, kind: 'agent', ts, text: m.content })
      }
      for (const tc of m.tool_calls ?? []) {
        let args: unknown = undefined
        try {
          args = JSON.parse(tc.function.arguments)
        } catch {
          args = undefined
        }
        const source = catalog ? resolveToolSource(catalog, tc.function.name) : undefined
        const block: ToolBlock = {
          id: `m-${blocks.length}`,
          kind: 'tool',
          ts,
          tool: tc.function.name,
          description: catalog ? resolveToolDescription(catalog, tc.function.name) : undefined,
          pluginId: source?.pluginId,
          pluginName: source?.pluginName,
          summary: toolSummary(tc.function.name, args),
          status: 'running',
          startedAt: ts,
          expanded: false,
        }
        pendingTools.set(tc.id, block)
        push(block)
      }
      continue
    }
    // tool 结果：按 tool_call_id 归属封口（正常路径紧邻其后）
    const block = pendingTools.get(m.tool_call_id)
    if (block) {
      const { output, isError } = toolContentToOutput(m.content)
      block.status = isError ? 'error' : 'ok'
      block.output = output
      block.outputTotalLines = output.split('\n').length
      pendingTools.delete(m.tool_call_id)
    }
  }
  // 收尾：中断遗留的 running 工具块按中断收口
  for (const b of blocks) {
    if (b.kind === 'tool' && b.status === 'running') {
      b.status = 'error'
      b.output = '(interrupted while running)'
    }
  }
  return blocks
}
