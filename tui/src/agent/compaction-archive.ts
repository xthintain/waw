/**
 * Durable per-session store of pre-compaction conversation slices.
 *
 * When aggressive compaction folds older messages into a concise summary (≥90%
 * history reduction), the full verbatim messages are archived here so the model
 * can list, search, and read back exact paths, outputs, or user instructions
 * via `session::read_compacted` whenever uncertain — without bloating context.
 */
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import type { LlmMessage } from '@waw/llm-compat'

/** Maximum archived compaction snapshots retained per session. */
export const MAX_ARCHIVES_PER_SESSION = 24

const ARCHIVE_ROOT = 'compaction-archives'
const DEFAULT_EXCERPT_RADIUS = 220
const DEFAULT_MAX_CHARS_PER_MESSAGE = 4_000
const DEFAULT_MAX_TOTAL_CHARS = 16_000
const MAX_ALLOWED_TOTAL_CHARS = 32_000

export interface CompactionArchiveMeta {
  id: string
  sessionId: string
  createdAt: number
  mode: 'model-summary' | 'extractive' | 'tool-trim'
  droppedCount: number
  keptCount: number
  historyBeforeTokens: number
  historyAfterTokens: number
  historyReductionPct: number
  beforeTokens: number
  afterTokens: number
  summaryPreview: string
}

export interface CompactionArchiveRecord {
  meta: CompactionArchiveMeta
  summary: string
  messages: LlmMessage[]
}

export interface SaveCompactionArchiveInput {
  sessionId: string
  mode: 'model-summary' | 'extractive' | 'tool-trim'
  messages: LlmMessage[]
  summary: string
  keptCount: number
  historyBeforeTokens: number
  historyAfterTokens: number
  historyReductionPct: number
  beforeTokens: number
  afterTokens: number
}

export interface CompactionArchiveSearchHit {
  archiveId: string
  createdAt: number
  messageIndex: number
  role: string
  toolName?: string
  excerpt: string
  fullChars: number
  matchedTerms: string[]
  score: number
}

export interface CompactionArchiveReadMessage {
  index: number
  role: string
  toolName?: string
  toolCallId?: string
  text: string
  truncated: boolean
  fullChars: number
}

export interface CompactionArchiveReadResult {
  archiveId: string
  meta: CompactionArchiveMeta
  summary?: string
  offset: number
  limit: number
  totalMessages: number
  hasMore: boolean
  truncatedByBudget: boolean
  messages: CompactionArchiveReadMessage[]
}

/** Tool name exposed to the model for reading pre-compaction context. */
export const READ_COMPACTED_TOOL_NAME = 'session::read_compacted'

function safeSlug(raw: string): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9._-]/g, '_')
  return cleaned.length > 0 && cleaned !== '.' && cleaned !== '..' ? cleaned : 'default'
}

function sessionArchiveDir(configDir: string, sessionId: string): string {
  return join(configDir, ARCHIVE_ROOT, safeSlug(sessionId))
}

function archiveFilePath(configDir: string, sessionId: string, archiveId: string): string {
  return join(sessionArchiveDir(configDir, sessionId), `${safeSlug(archiveId)}.json`)
}

function createArchiveId(now = Date.now()): string {
  const stamp = now.toString(36)
  const suffix = randomBytes(2).toString('hex')
  return `cmp-${stamp}-${suffix}`
}

/** Concise footer appended to `[上下文压缩]` so the model knows it can read back exact details. */
export function formatArchivePromptNotice(archiveId: string, droppedCount: number): string {
  return (
    `[上下文归档] 本次折叠的 ${droppedCount} 条完整历史已归档为 \`${archiveId}\`。` +
    `若对更早的文件路径、命令输出、报错原文或用户原话不确定，请调用 \`${READ_COMPACTED_TOOL_NAME}\`（支持 list / search / read）直接回查，不要猜测。`
  )
}

function extractMessageText(message: LlmMessage): {
  text: string
  toolName?: string
  toolCallId?: string
} {
  if (message.role === 'tool') {
    return {
      text: typeof message.content === 'string' ? message.content : String(message.content ?? ''),
      toolCallId: message.tool_call_id,
    }
  }
  if (message.role === 'assistant') {
    const parts: string[] = []
    if (message.content) parts.push(message.content)
    const names: string[] = []
    for (const call of message.tool_calls ?? []) {
      names.push(call.function.name)
      parts.push(`[tool_call ${call.function.name}] ${call.function.arguments ?? ''}`)
    }
    return {
      text: parts.join('\n'),
      ...(names.length > 0 ? { toolName: names.join(', ') } : {}),
    }
  }
  if (message.role === 'user') {
    if (typeof message.content === 'string') return { text: message.content }
    if (Array.isArray(message.content)) {
      const text = message.content
        .map((part) =>
          part.type === 'text' ? part.text : `[image: ${part.image_url.url.slice(0, 48)}]`,
        )
        .join('\n')
      return { text }
    }
  }
  return { text: '' }
}

function clipText(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false }
  const head = Math.max(80, Math.floor(maxChars * 0.65))
  const tail = Math.max(40, maxChars - head)
  const omitted = text.length - head - tail
  return {
    text: `${text.slice(0, head)}\n…[省略 ${omitted} 字符]…\n${text.slice(-tail)}`,
    truncated: true,
  }
}

function excerptAround(text: string, terms: string[], radius = DEFAULT_EXCERPT_RADIUS): string {
  const lower = text.toLowerCase()
  let at = -1
  for (const term of terms) {
    const idx = lower.indexOf(term)
    if (idx >= 0 && (at < 0 || idx < at)) at = idx
  }
  if (at < 0) return text.slice(0, radius * 2)
  const start = Math.max(0, at - radius)
  const end = Math.min(text.length, at + radius)
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`
}

async function readArchiveFile(file: string): Promise<CompactionArchiveRecord | null> {
  try {
    const raw = await readFile(file, 'utf8')
    const parsed = JSON.parse(raw) as CompactionArchiveRecord
    if (!parsed?.meta?.id || !Array.isArray(parsed.messages)) return null
    return parsed
  } catch {
    return null
  }
}

async function pruneSessionArchives(dir: string): Promise<void> {
  let names: string[]
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith('.json'))
  } catch {
    return
  }
  if (names.length <= MAX_ARCHIVES_PER_SESSION) return
  const entries: Array<{ name: string; createdAt: number }> = []
  for (const name of names) {
    const rec = await readArchiveFile(join(dir, name))
    entries.push({ name, createdAt: rec?.meta.createdAt ?? 0 })
  }
  entries.sort((a, b) => b.createdAt - a.createdAt)
  for (const stale of entries.slice(MAX_ARCHIVES_PER_SESSION)) {
    await unlink(join(dir, stale.name)).catch(() => undefined)
  }
}

/** Save a pre-compaction slice atomically and prune oldest entries past cap. */
export async function saveCompactionArchive(
  configDir: string,
  input: SaveCompactionArchiveInput,
): Promise<CompactionArchiveMeta> {
  const createdAt = Date.now()
  const id = createArchiveId(createdAt)
  const dir = sessionArchiveDir(configDir, input.sessionId)
  await mkdir(dir, { recursive: true })
  const summaryPreview = input.summary.replace(/\s+/g, ' ').trim().slice(0, 220)
  const meta: CompactionArchiveMeta = {
    id,
    sessionId: input.sessionId,
    createdAt,
    mode: input.mode,
    droppedCount: input.messages.length,
    keptCount: input.keptCount,
    historyBeforeTokens: input.historyBeforeTokens,
    historyAfterTokens: input.historyAfterTokens,
    historyReductionPct: input.historyReductionPct,
    beforeTokens: input.beforeTokens,
    afterTokens: input.afterTokens,
    summaryPreview,
  }
  const record: CompactionArchiveRecord = {
    meta,
    summary: input.summary,
    messages: input.messages,
  }
  const target = archiveFilePath(configDir, input.sessionId, id)
  const tmp = `${target}.tmp-${process.pid}-${randomBytes(2).toString('hex')}`
  await writeFile(tmp, JSON.stringify(record), 'utf8')
  await rename(tmp, target)
  await pruneSessionArchives(dir)
  return meta
}

/** List archives for one session, newest first (metadata only). */
export async function listCompactionArchives(
  configDir: string,
  sessionId: string,
): Promise<CompactionArchiveMeta[]> {
  const dir = sessionArchiveDir(configDir, sessionId)
  let names: string[]
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith('.json'))
  } catch {
    return []
  }
  const list: CompactionArchiveMeta[] = []
  for (const name of names) {
    const rec = await readArchiveFile(join(dir, name))
    if (rec) list.push(rec.meta)
  }
  list.sort((a, b) => b.createdAt - a.createdAt)
  return list
}

/** Search pre-compaction messages across one archive or all archives of a session. */
export async function searchCompactionArchives(
  configDir: string,
  sessionId: string,
  opts: {
    query: string
    archiveId?: string
    roles?: string[]
    matchMode?: 'any' | 'all'
    limit?: number
  },
): Promise<{
  archiveCount: number
  messagesScanned: number
  hits: CompactionArchiveSearchHit[]
}> {
  const terms = opts.query
    .trim()
    .split(/\s+/)
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean)
  if (terms.length === 0) return { archiveCount: 0, messagesScanned: 0, hits: [] }

  const matchMode = opts.matchMode === 'all' ? 'all' : 'any'
  const limit = Math.max(1, Math.min(40, Math.floor(opts.limit ?? 15) || 15))
  const roleFilter = opts.roles?.length
    ? new Set(opts.roles.map((r) => r.trim().toLowerCase()).filter(Boolean))
    : null

  const metas = opts.archiveId
    ? [{ id: opts.archiveId }]
    : await listCompactionArchives(configDir, sessionId)

  const hits: CompactionArchiveSearchHit[] = []
  let archiveCount = 0
  let messagesScanned = 0

  for (const item of metas) {
    const rec = await readArchiveFile(archiveFilePath(configDir, sessionId, item.id))
    if (!rec) continue
    archiveCount += 1
    for (let i = 0; i < rec.messages.length; i += 1) {
      const m = rec.messages[i]
      if (!m) continue
      messagesScanned += 1
      if (roleFilter && !roleFilter.has(m.role)) continue
      const extracted = extractMessageText(m)
      if (!extracted.text) continue
      const lower = extracted.text.toLowerCase()
      const matched = terms.filter((t) => lower.includes(t))
      if (matched.length === 0) continue
      if (matchMode === 'all' && matched.length !== terms.length) continue
      hits.push({
        archiveId: rec.meta.id,
        createdAt: rec.meta.createdAt,
        messageIndex: i,
        role: m.role,
        ...(extracted.toolName ? { toolName: extracted.toolName } : {}),
        excerpt: excerptAround(extracted.text, matched),
        fullChars: extracted.text.length,
        matchedTerms: matched,
        score: Number((matched.length / terms.length).toFixed(3)),
      })
    }
  }

  hits.sort(
    (a, b) => b.score - a.score || b.createdAt - a.createdAt || b.messageIndex - a.messageIndex,
  )
  return {
    archiveCount,
    messagesScanned,
    hits: hits.slice(0, limit),
  }
}

/** Read verbatim messages from a compaction archive with strict char budgets. */
export async function readCompactionArchive(
  configDir: string,
  sessionId: string,
  opts: {
    archiveId?: string
    offset?: number
    limit?: number
    messageIndex?: number
    includeSummary?: boolean
    maxCharsPerMessage?: number
    maxTotalChars?: number
  } = {},
): Promise<CompactionArchiveReadResult | null> {
  let targetId = opts.archiveId?.trim()
  if (!targetId) {
    const list = await listCompactionArchives(configDir, sessionId)
    targetId = list[0]?.id
  }
  if (!targetId) return null
  const rec = await readArchiveFile(archiveFilePath(configDir, sessionId, targetId))
  if (!rec) return null

  const totalMessages = rec.messages.length
  const hasSingleIndex = typeof opts.messageIndex === 'number' && Number.isFinite(opts.messageIndex)
  const offset = hasSingleIndex
    ? Math.max(0, Math.min(totalMessages, Math.floor(opts.messageIndex!)))
    : Math.max(0, Math.min(totalMessages, Math.floor(opts.offset ?? 0) || 0))
  const limit = hasSingleIndex ? 1 : Math.max(1, Math.min(30, Math.floor(opts.limit ?? 8) || 8))
  const perMessageCap = Math.max(
    400,
    Math.min(16_000, Math.floor(opts.maxCharsPerMessage ?? DEFAULT_MAX_CHARS_PER_MESSAGE)),
  )
  const totalCap = Math.max(
    1_000,
    Math.min(MAX_ALLOWED_TOTAL_CHARS, Math.floor(opts.maxTotalChars ?? DEFAULT_MAX_TOTAL_CHARS)),
  )

  const out: CompactionArchiveReadMessage[] = []
  let charsUsed = 0
  let truncatedByBudget = false
  const end = Math.min(totalMessages, offset + limit)

  for (let i = offset; i < end; i += 1) {
    const m = rec.messages[i]
    if (!m) continue
    const extracted = extractMessageText(m)
    const remaining = totalCap - charsUsed
    if (remaining <= 200 && out.length > 0) {
      truncatedByBudget = true
      break
    }
    const cap = Math.min(perMessageCap, Math.max(200, remaining))
    const clipped = clipText(extracted.text, cap)
    charsUsed += clipped.text.length
    out.push({
      index: i,
      role: m.role,
      ...(extracted.toolName ? { toolName: extracted.toolName } : {}),
      ...(extracted.toolCallId ? { toolCallId: extracted.toolCallId } : {}),
      text: clipped.text,
      truncated: clipped.truncated,
      fullChars: extracted.text.length,
    })
  }

  return {
    archiveId: rec.meta.id,
    meta: rec.meta,
    ...(opts.includeSummary ? { summary: rec.summary } : {}),
    offset,
    limit,
    totalMessages,
    hasMore: offset + out.length < totalMessages,
    truncatedByBudget,
    messages: out,
  }
}
