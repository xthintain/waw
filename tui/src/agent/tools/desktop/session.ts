import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { LlmMessage } from '@waw/llm-compat'
import type { ToolRegistry } from '../../tool-registry.js'
import type { DesktopToolPorts } from '../../desktop-ports/types.js'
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
  registry.upsert(
    {
      name: 'session::set_title',
      description:
        'Set the sidebar title for this chat thread. Call once early in a new conversation when the title is still the default placeholder. Prefer a short Chinese summary of the user intent (≤40 chars).',
      inputSchema: {
        type: 'object',
        properties: {
          title: {
            type: 'string',
            description: 'Short thread title shown in the sidebar (≤40 chars).',
          },
        },
        required: ['title'],
      },
      usage: '侧栏标题仍为默认占位时，本轮尽早调用，用 ≤40 字中文标题概括用户意图；只需一次。',
      source: 'builtin',
      category: 'session',
    },
    async (args) => {
      const raw = args.title
      if (typeof raw !== 'string') return textResult('title must be a string', true)
      const title = raw.replace(/\s+/g, ' ').trim()
      if (!title) return textResult('title must not be empty', true)
      if (title === '新会话') return textResult('title must not be the default placeholder', true)
      const normalized = title.slice(0, 40)
      ports.session.setTitle(normalized)
      return jsonResult({ ok: true, title: normalized })
    },
  )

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

      const sessions: Array<{ file: string; meta: SessionMetaLine; messages: LlmMessage[] }> = []
      for (const candidate of candidates.slice(0, maxSessions)) {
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
            archived: false,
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
}
