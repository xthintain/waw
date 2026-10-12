// 跨会话对话上下文检索：优先读 PG（DATABASE_URL 指向主库或只读副本），L1 memory 覆盖未落盘数据。
import type { SessionMessage } from '@desktop/shared-types'
import type { PrismaService } from '@desktop/host/db/prisma.service'
import type { ConversationMemory } from './conversation-memory'
import type { LlmMessage } from '@desktop/llm-hub/llm-provider'
import { llmUserText } from '@desktop/llm-hub/llm-provider'
import type { SessionRecord, SessionStore } from './session-store'
import {
  pickRicherSnapshot,
  snapshotRichness,
  type MemorySnapshot,
} from './prisma-conversation-memory'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('conversation-context-search', 'db', 'basic')

const DEFAULT_LIMIT = 30
const MAX_LIMIT = 100
const DEFAULT_MAX_SESSIONS = 50
const MAX_SESSIONS = 200
const EXCERPT_LEN = 320

export type ConversationSearchSource = 'ui' | 'llm' | 'both'
export type ConversationSearchScope = 'current' | 'all'
export type ConversationMatchMode = 'all' | 'any'

export interface ConversationSearchOptions {
  userId: string
  query: string
  filterNotes?: string
  exclude?: string
  sessionId?: string
  currentSessionId?: string
  scope?: ConversationSearchScope
  includeArchived?: boolean
  source?: ConversationSearchSource
  roles?: string[]
  matchMode?: ConversationMatchMode
  limit?: number
  maxSessions?: number
  since?: string
  until?: string
}

export interface ConversationSearchHit {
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

export interface ConversationSearchResult {
  query: string
  filterNotes?: string
  exclude?: string
  matchMode: ConversationMatchMode
  source: ConversationSearchSource
  dataSource: 'database' | 'memory'
  sessionsScanned: number
  messagesScanned: number
  count: number
  hits: ConversationSearchHit[]
}

interface SearchableMessage {
  sessionId: string
  sessionTitle: string
  archived: boolean
  role: string
  text: string
  createdAt?: string
  messageId?: string
  source: 'ui' | 'llm'
}

function parseTerms(raw: string): string[] {
  return raw
    .trim()
    .split(/\s+/)
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean)
}

function normalizeRoles(roles?: string[]): Set<string> | null {
  if (!roles?.length) return null
  return new Set(roles.map((r) => r.trim().toLowerCase()).filter(Boolean))
}

function withinRange(iso: string | undefined, since?: string, until?: string): boolean {
  if (!iso) return true
  const ts = Date.parse(iso)
  if (Number.isNaN(ts)) return true
  if (since) {
    const s = Date.parse(since)
    if (!Number.isNaN(s) && ts < s) return false
  }
  if (until) {
    const u = Date.parse(until)
    if (!Number.isNaN(u) && ts > u) return false
  }
  return true
}

function textFromUiMessage(msg: SessionMessage): string {
  const parts = [msg.text]
  for (const b of msg.blocks ?? []) {
    if (b.kind === 'text') parts.push(b.text)
    else if (b.kind === 'thinking') parts.push(b.text)
    else if (b.kind === 'tool') {
      parts.push(b.run.tool)
      if (b.run.result) parts.push(JSON.stringify(b.run.result))
    }
  }
  return parts.filter(Boolean).join('\n')
}

function textFromLlmMessage(msg: LlmMessage, index: number): { role: string; text: string } {
  if (msg.role === 'user') return { role: 'user', text: llmUserText(msg.content) }
  if (msg.role === 'tool') return { role: 'tool', text: msg.content }
  const parts: string[] = []
  if (msg.content) parts.push(msg.content)
  if (msg.tool_calls?.length) {
    parts.push(msg.tool_calls.map((t) => `${t.function.name}(${t.function.arguments})`).join('\n'))
  }
  return { role: 'assistant', text: parts.join('\n') || `[assistant#${index}]` }
}

function isWorkflowNoise(text: string, role: string): boolean {
  return role === 'user' && /^\[workflow:[^\]]+\]/.test(text.trim())
}

function scoreText(
  text: string,
  terms: string[],
  phrase: string,
  matchMode: ConversationMatchMode,
): {
  score: number
  matched: string[]
} {
  const hay = text.toLowerCase()
  const matched = terms.filter((t) => hay.includes(t))
  if (matchMode === 'all' && matched.length < terms.length) {
    return { score: 0, matched: [] }
  }
  if (matchMode === 'any' && matched.length === 0 && !hay.includes(phrase)) {
    return { score: 0, matched: [] }
  }
  let score = matched.length * 10
  if (phrase && hay.includes(phrase)) score += 20
  return { score, matched }
}

function excerpt(text: string): string {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  if (oneLine.length <= EXCERPT_LEN) return oneLine
  return `${oneLine.slice(0, EXCERPT_LEN)}…`
}

export class ConversationContextSearchService {
  constructor(
    private readonly sessions: SessionStore,
    private readonly memory: ConversationMemory,
    private readonly prisma?: PrismaService,
  ) {}

  async search(opts: ConversationSearchOptions): Promise<ConversationSearchResult> {
    const startedAt = Date.now()
    log.info(
      { userId: opts.userId, queryLen: opts.query?.length ?? 0, scope: opts.scope ?? 'all' },
      'conversation search start',
    )
    try {
      const query = opts.query.trim()
      if (!query) {
        throw new Error('query is required')
      }
      const terms = parseTerms(query)
      const excludeTerms = opts.exclude ? parseTerms(opts.exclude) : []
      const phrase = query.toLowerCase()
      const matchMode = opts.matchMode ?? 'any'
      const source = opts.source ?? 'both'
      const limit = Math.min(
        Math.max(1, Math.floor(opts.limit ?? DEFAULT_LIMIT) || DEFAULT_LIMIT),
        MAX_LIMIT,
      )
      const maxSessions = Math.min(
        Math.max(1, Math.floor(opts.maxSessions ?? DEFAULT_MAX_SESSIONS) || DEFAULT_MAX_SESSIONS),
        MAX_SESSIONS,
      )
      const roleFilter = normalizeRoles(opts.roles)

      const sessionList = await this.resolveSessions(opts, maxSessions)
      const dataSource = this.prisma ? 'database' : 'memory'
      const messages: SearchableMessage[] = []
      let messagesScanned = 0

      for (const session of sessionList) {
        const snap = await this.loadSnapshot(session.id, opts.userId)
        if (source === 'ui' || source === 'both') {
          for (const msg of snap.uiMessages) {
            if (isWorkflowNoise(msg.text, msg.role)) continue
            if (roleFilter && !roleFilter.has(msg.role)) continue
            if (!withinRange(msg.createdAt, opts.since, opts.until)) continue
            messagesScanned++
            messages.push({
              sessionId: session.id,
              sessionTitle: session.title,
              archived: session.archived,
              role: msg.role,
              text: textFromUiMessage(msg),
              createdAt: msg.createdAt,
              messageId: msg.id,
              source: 'ui',
            })
          }
        }
        if (source === 'llm' || source === 'both') {
          for (let index = 0; index < snap.llmMessages.length; index++) {
            const msg = snap.llmMessages[index]!
            const { role, text } = textFromLlmMessage(msg, index)
            if (roleFilter && !roleFilter.has(role)) continue
            messagesScanned++
            messages.push({
              sessionId: session.id,
              sessionTitle: session.title,
              archived: session.archived,
              role,
              text,
              source: 'llm',
            })
          }
        }
      }

      const hits: ConversationSearchHit[] = []
      for (const msg of messages) {
        const { score, matched } = scoreText(msg.text, terms, phrase, matchMode)
        if (score <= 0) continue
        if (excludeTerms.some((t) => msg.text.toLowerCase().includes(t))) continue
        let finalScore = score
        if (msg.sessionTitle.toLowerCase().includes(phrase)) finalScore += 5
        hits.push({
          sessionId: msg.sessionId,
          sessionTitle: msg.sessionTitle,
          archived: msg.archived,
          messageId: msg.messageId,
          role: msg.role,
          excerpt: excerpt(msg.text),
          fullTextLength: msg.text.length,
          createdAt: msg.createdAt,
          source: msg.source,
          score: finalScore,
          matchedTerms: matched,
        })
      }

      hits.sort((a, b) => b.score - a.score || (b.createdAt ?? '').localeCompare(a.createdAt ?? ''))

      const result: ConversationSearchResult = {
        query,
        filterNotes: opts.filterNotes,
        exclude: opts.exclude,
        matchMode,
        source,
        dataSource,
        sessionsScanned: sessionList.length,
        messagesScanned,
        count: Math.min(hits.length, limit),
        hits: hits.slice(0, limit),
      }
      log.info(
        { userId: opts.userId, count: result.count, ms: Date.now() - startedAt },
        'conversation search done',
      )
      return result
    } catch (err) {
      log.error(
        { userId: opts.userId, err: err instanceof Error ? err.message : String(err) },
        'conversation search failed',
      )
      throw err
    }
  }

  private async resolveSessions(
    opts: ConversationSearchOptions,
    maxSessions: number,
  ): Promise<SessionRecord[]> {
    if (opts.sessionId) {
      const one = await this.sessions.get(opts.userId, opts.sessionId)
      return one ? [one] : []
    }
    const scope = opts.scope ?? 'all'
    if (scope === 'current') {
      const sid = opts.currentSessionId
      if (!sid) return []
      const one = await this.sessions.get(opts.userId, sid)
      return one ? [one] : []
    }
    const all = await this.sessions.list(opts.userId, {
      includeArchived: opts.includeArchived ?? false,
    })
    return all.slice(0, maxSessions)
  }

  private async loadSnapshot(sessionId: string, userId: string): Promise<MemorySnapshot> {
    const l1: MemorySnapshot = {
      llmMessages: this.memory.getLlmMessages(sessionId, userId),
      uiMessages: this.memory.getUiMessages(sessionId, userId),
      checkpoint: this.memory.getCheckpoint(sessionId, userId) ?? null,
      goal: this.memory.getGoal(sessionId, userId),
    }
    if (!this.prisma) return l1

    const row = await this.prisma.wawSessionMemory.findFirst({
      where: { sessionId, userId },
      select: { llmMessages: true, uiMessages: true, checkpoint: true },
    })
    if (!row) return l1

    const fromPg: MemorySnapshot = {
      llmMessages: (row.llmMessages as unknown as LlmMessage[]) ?? [],
      uiMessages: (row.uiMessages as unknown as SessionMessage[]) ?? [],
      checkpoint: null,
      goal: null,
    }
    const best = pickRicherSnapshot(fromPg, l1) ?? l1
    return snapshotRichness(l1) > snapshotRichness(best) ? l1 : best
  }
}
