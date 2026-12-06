import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { LlmMessage } from '@waw/llm-compat'
import type { ToolRegistry } from '../../tool-registry.js'
import type { DesktopToolPorts } from '../../desktop-ports/types.js'
import {
  listCompactionArchives,
  READ_COMPACTED_TOOL_NAME,
  readCompactionArchive,
  searchCompactionArchives,
} from '../../compaction-archive.js'
import { jsonResult, textResult } from '../_result.js'

type SessionMetaLine = {
  id?: string
  title?: string
  createdAt?: number
  updatedAt?: number
}

type SearchHit = {
  sessionId: string
  sessionTitle: string
  archived: boolean
  messageId?: string
  role: string
  excerpt: string
  fullTextLength: number
  createdAt?: string
  source: 'ui' | 'llm'
  score: number
  matchedTerms: string[]
}

const EXCERPT_RADIUS = 160

function messageText(m: LlmMessage): string {
  if (m.role === 'tool') return String(m.content ?? '')
  if (m.role === 'assistant') {
    const parts: string[] = []
    if (m.content) parts.push(m.content)
    for (const call of m.tool_calls ?? []) parts.push(call.function.arguments)
    return parts.join('\n')
  }
  if (m.role === 'user') {
    if (typeof m.content === 'string') return m.content
    if (Array.isArray(m.content)) {
      return m.content.map((p) => (p.type === 'text' ? p.text : p.image_url.url)).join('\n')
    }
    return ''
  }
  return ''
}

function termsOf(raw: unknown): string[] {
  return String(raw ?? '')
    .trim()
    .split(/\s+/)
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean)
}

function excerptAround(text: string, terms: string[]): string {
  const lower = text.toLowerCase()
  let at = -1
  for (const t of terms) {
    const i = lower.indexOf(t)
    if (i >= 0 && (at < 0 || i < at)) at = i
  }
  if (at < 0) return text.slice(0, EXCERPT_RADIUS * 2)
  const start = Math.max(0, at - EXCERPT_RADIUS)
  const end = Math.min(text.length, at + EXCERPT_RADIUS)
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`
}

type ParsedSession = {
  meta: SessionMetaLine
  messages: LlmMessage[]
}

async function readSession(file: string): Promise<ParsedSession | null> {
  try {
    const raw = await readFile(file, 'utf8')
    const meta: SessionMetaLine = {}
    const messages: LlmMessage[] = []
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue
      try {
        const parsed = JSON.parse(line) as { meta?: SessionMetaLine; m?: LlmMessage }
        if (parsed.meta) Object.assign(meta, parsed.meta)
        else if (parsed.m) messages.push(parsed.m)
      } catch {
        // Skip corrupt lines.
      }
    }
    return { meta, messages }
  } catch {
    return null
  }
}

export function registerDesktopSessionTools(registry: ToolRegistry, ports: DesktopToolPorts): void {
  // Schema copied from search-conversation-context.tool.ts. Desktop searches
  // the local JSONL transcripts; there is no PG and no separate UI/LLM feeds,
  // so every hit is reported with source='llm' and dataSource='memory'.
  registry.upsert(
    {
      name: 'session::search_context',
      description:
        'Search conversation history across sessions from database/memory. Use query terms for keyword match; use filterNotes to record subjective filter intent; use exclude to omit unwanted topics. Returns excerpts with session title, role, and score.',
      inputSchema: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description:
              'Keywords to match (space-separated). Translate subjective filters into concrete terms, e.g. "EINVAL ffs_ready kernel".',
          },
          filterNotes: {
            type: 'string',
            description:
              'Optional subjective filter description (echoed in results for audit), e.g. "only debugging threads about USB gadget".',
          },
          exclude: {
            type: 'string',
            description: 'Exclude hits containing these terms (space-separated).',
          },
          sessionId: {
            type: 'string',
            description: 'Limit search to one session owned by the user.',
          },
          scope: {
            type: 'string',
            enum: ['current', 'all'],
            description: 'current = active session only; all = all sessions (default all).',
          },
          includeArchived: {
            type: 'boolean',
            description: 'Include archived sessions when scope=all.',
          },
          source: {
            type: 'string',
            enum: ['ui', 'llm', 'both'],
            description: 'ui = display messages; llm = model feed; both (default).',
          },
          roles: {
            type: 'array',
            items: { type: 'string' },
            description: 'Filter by role: user, assistant, system, tool.',
          },
          matchMode: {
            type: 'string',
            enum: ['all', 'any'],
            description: 'all = every query term must match; any = any term (default any).',
          },
          limit: { type: 'number', description: 'Max hits (default 30, max 100).' },
          maxSessions: {
            type: 'number',
            description: 'Max sessions to scan when scope=all (default 50).',
          },
          since: { type: 'string', description: 'ISO datetime: only messages after this time.' },
          until: { type: 'string', description: 'ISO datetime: only messages before this time.' },
        },
        required: ['query'],
      },
      usage: '跨会话搜索对话历史（本机 JSONL）。用关键词匹配，支持过滤/排除，返回带评分摘要。',
      source: 'builtin',
      category: 'session',
    },
    async (args, ctx) => {
      const query = String(args.query ?? '').trim()
      if (!query) return textResult('query is required', true)
      const terms = termsOf(query)
      const excludeTerms = termsOf(args.exclude)
      const matchMode = String(args.matchMode ?? 'any') === 'all' ? 'all' : 'any'
      const scope = String(args.scope ?? 'all') === 'current' ? 'current' : 'all'
      const roleFilter = Array.isArray(args.roles)
        ? new Set(args.roles.map((r) => String(r).toLowerCase()))
        : null
      const limit = Math.max(1, Math.min(100, Number(args.limit ?? 30) || 30))
      const maxSessions = Math.max(1, Math.min(500, Number(args.maxSessions ?? 50) || 50))
      const sinceMs = args.since ? Date.parse(String(args.since)) : undefined
      const untilMs = args.until ? Date.parse(String(args.until)) : undefined
      const onlySessionId =
        scope === 'current'
          ? (ctx.sessionId ?? ports.session.getId())
          : String(args.sessionId ?? '').trim() || undefined
      if (scope === 'current' && !onlySessionId) {
        return textResult('no active session', true)
      }

      const dir = join(ports.configDir, 'sessions')
      let files: string[]
      try {
        files = (await readdir(dir)).filter((f) => f.endsWith('.jsonl'))
      } catch {
        files = []
      }

      const candidates: Array<{ file: string; id: string; mtimeMs: number }> = []
      for (const name of files) {
        const id = name.replace(/\.jsonl$/, '')
        if (onlySessionId && id !== onlySessionId) continue
        const file = join(dir, name)
        let mtimeMs = 0
        try {
          mtimeMs = (await stat(file)).mtimeMs
        } catch {
          /* unreadable file: keep it last rather than dropping it */
        }
        candidates.push({ file, id, mtimeMs })
      }
      // Pick the newest sessions BEFORE reading bodies; readdir order is not
      // chronological, so slicing first made the scan set arbitrary.
      candidates.sort((a, b) => b.mtimeMs - a.mtimeMs)

      // Archived conversations are hidden unless asked for. The flag lives in the
      // meta cache (the JSONL header does not carry it), so it is read once per
      // scan rather than guessed — the old code reported `archived: false` for
      // every hit, which made `includeArchived` a parameter with no effect.
      const archivedIds = ports.archivedSessions?.() ?? new Set<string>()
      const includeArchived = args.includeArchived === true

      const sessions: Array<{ file: string; meta: SessionMetaLine; messages: LlmMessage[] }> = []
      for (const candidate of candidates.slice(0, maxSessions)) {
        if (!includeArchived && archivedIds.has(candidate.id)) continue
        const parsed = await readSession(candidate.file)
        if (!parsed) continue
        parsed.meta.id = parsed.meta.id || candidate.id
        sessions.push({ file: candidate.file, meta: parsed.meta, messages: parsed.messages })
      }

      const hits: SearchHit[] = []
      let messagesScanned = 0
      for (const session of sessions) {
        if (hits.length >= limit) break
        const updatedAt = session.meta.updatedAt ?? 0
        if (sinceMs !== undefined && Number.isFinite(sinceMs) && updatedAt < sinceMs) continue
        if (untilMs !== undefined && Number.isFinite(untilMs) && updatedAt > untilMs) continue
        const title = session.meta.title || session.meta.id || ''
        for (let i = 0; i < session.messages.length; i++) {
          if (hits.length >= limit) break
          const m = session.messages[i]!
          messagesScanned++
          if (roleFilter && !roleFilter.has(m.role)) continue
          const text = messageText(m)
          if (!text) continue
          const lower = text.toLowerCase()
          const matched = terms.filter((t) => lower.includes(t))
          if (matched.length === 0) continue
          if (matchMode === 'all' && matched.length !== terms.length) continue
          if (excludeTerms.some((t) => lower.includes(t))) continue
          hits.push({
            sessionId: session.meta.id || '',
            sessionTitle: title,
            archived: session.meta.id ? archivedIds.has(session.meta.id) : false,
            messageId: `${session.meta.id}:${i}`,
            role: m.role,
            excerpt: excerptAround(text, matched),
            fullTextLength: text.length,
            createdAt: updatedAt ? new Date(updatedAt).toISOString() : undefined,
            source: 'llm',
            score: Number((matched.length / terms.length).toFixed(3)),
            matchedTerms: matched,
          })
        }
      }
      hits.sort((a, b) => b.score - a.score)

      return jsonResult({
        query,
        filterNotes: args.filterNotes ? String(args.filterNotes) : undefined,
        exclude: args.exclude ? String(args.exclude) : undefined,
        matchMode,
        source: String(args.source ?? 'both'),
        dataSource: 'memory',
        sessionsScanned: sessions.length,
        messagesScanned,
        count: hits.length,
        hits,
      })
    },
  )

  registry.upsert(
    {
      name: READ_COMPACTED_TOOL_NAME,
      description:
        'Read or search pre-compaction conversation history archived during context compaction for the current session. Use when uncertain about earlier file paths, command outputs, error text, or exact user instructions that were folded into a summary.',
      inputSchema: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['list', 'search', 'read'],
            description:
              'list = list compaction archives; search = keyword search inside archived messages; read = read verbatim messages by offset/limit or messageIndex.',
          },
          archiveId: {
            type: 'string',
            description:
              'Archive id from `[上下文归档]` or `action:"list"`. Optional for search (searches all archives) and read (defaults to latest archive).',
          },
          query: {
            type: 'string',
            description: 'Space-separated keywords (required for action:"search").',
          },
          roles: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional role filter for search: user, assistant, tool.',
          },
          matchMode: {
            type: 'string',
            enum: ['any', 'all'],
            description: 'For search: any (default) or all query terms must match.',
          },
          offset: {
            type: 'number',
            description: 'Start message index for action:"read" (default 0).',
          },
          limit: {
            type: 'number',
            description:
              'Max messages for read (default 8, max 30) or hits for search (default 15, max 40).',
          },
          messageIndex: {
            type: 'number',
            description: 'Read a single exact message index returned by search.',
          },
          includeSummary: {
            type: 'boolean',
            description: 'Include the saved compaction summary alongside messages on read.',
          },
          maxCharsPerMessage: {
            type: 'number',
            description: 'Per-message char cap on read (default 4000, max 16000).',
          },
        },
        required: ['action'],
      },
      usage:
        '回查本会话被上下文压缩折叠前的完整历史归档（list / search / read）。不确定更早细节时先用 search 定位 messageIndex，再按需 read。',
      source: 'builtin',
      category: 'session',
    },
    async (args, ctx) => {
      const sessionId = ctx.sessionId ?? ports.session.getId()
      if (!sessionId) return textResult('no active session', true)

      const action = String(args.action ?? '').trim()
      const archiveId =
        typeof args.archiveId === 'string' && args.archiveId.trim()
          ? args.archiveId.trim()
          : undefined

      if (action === 'list') {
        const archives = await listCompactionArchives(ports.configDir, sessionId)
        return jsonResult({
          sessionId,
          count: archives.length,
          archives,
        })
      }

      if (action === 'search') {
        const query = String(args.query ?? '').trim()
        if (!query) return textResult('query is required when action is "search"', true)
        const roles = Array.isArray(args.roles) ? args.roles.map((r) => String(r)) : undefined
        const matchMode = String(args.matchMode ?? 'any') === 'all' ? 'all' : 'any'
        const limit = typeof args.limit === 'number' ? args.limit : undefined
        const result = await searchCompactionArchives(ports.configDir, sessionId, {
          query,
          ...(archiveId ? { archiveId } : {}),
          ...(roles ? { roles } : {}),
          matchMode,
          ...(limit !== undefined ? { limit } : {}),
        })
        return jsonResult({
          sessionId,
          query,
          ...(archiveId ? { archiveId } : {}),
          ...result,
        })
      }

      if (action === 'read') {
        const result = await readCompactionArchive(ports.configDir, sessionId, {
          ...(archiveId ? { archiveId } : {}),
          ...(typeof args.offset === 'number' ? { offset: args.offset } : {}),
          ...(typeof args.limit === 'number' ? { limit: args.limit } : {}),
          ...(typeof args.messageIndex === 'number' ? { messageIndex: args.messageIndex } : {}),
          ...(args.includeSummary === true ? { includeSummary: true } : {}),
          ...(typeof args.maxCharsPerMessage === 'number'
            ? { maxCharsPerMessage: args.maxCharsPerMessage }
            : {}),
        })
        if (!result) {
          return textResult(
            archiveId
              ? `compaction archive not found: ${archiveId}`
              : 'no compaction archives found for this session',
            true,
          )
        }
        return jsonResult({ sessionId, ...result })
      }

      return textResult(
        `unsupported action: ${action || '(empty)'}; expected list | search | read`,
        true,
      )
    },
  )
}
