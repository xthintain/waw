// search_conversation_context：跨会话检索历史对话（PG / memory），支持主观筛选词与排除词。
import type { CallToolResult, ToolDefinition } from '@desktop/shared-types'
import {
  ConversationContextSearchService,
  type ConversationMatchMode,
  type ConversationSearchScope,
  type ConversationSearchSource,
} from '@desktop/session/conversation-context-search.service'
import type { ConversationMemory } from '@desktop/session/conversation-memory'
import type { PrismaService } from '@desktop/host/db/prisma.service'
import type { SessionStore } from '@desktop/session/session-store'
import type { ToolHandler, ToolRegistry } from './tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from './builtin-ids'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('search-context', 'tool', 'basic')

export const searchConversationContextTool: ToolDefinition = {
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
  usage: '跨会话搜索对话历史（数据库/内存）。用关键词匹配，支持过滤/排除，返回带评分摘要。',
  source: 'builtin',
}

function parseEnum<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  const s = String(value ?? '').trim()
  return allowed.includes(s as T) ? (s as T) : undefined
}

export function createSearchConversationContextHandler(
  search: ConversationContextSearchService,
): ToolHandler {
  return async (args, ctx): Promise<CallToolResult> => {
    const requestId = ctx.requestId
    const query = String(args.query ?? '').trim()
    log.info(
      {
        requestId,
        event: 'search_context.start',
        query: query || undefined,
        scope: args.scope ?? undefined,
      },
      'session::search_context start',
    )
    const t0 = Date.now()
    if (!ctx.userId) {
      return { content: [{ type: 'text', text: 'user context required' }], isError: true }
    }
    if (!query) {
      log.warn(
        { requestId, event: 'search_context.failed', ms: Date.now() - t0, reason: 'empty query' },
        'session::search_context empty query',
      )
      return { content: [{ type: 'text', text: 'query is required' }], isError: true }
    }
    try {
      const result = await search.search({
        userId: ctx.userId,
        query,
        filterNotes: args.filterNotes ? String(args.filterNotes) : undefined,
        exclude: args.exclude ? String(args.exclude) : undefined,
        sessionId: args.sessionId ? String(args.sessionId) : undefined,
        currentSessionId: ctx.sessionId,
        scope: parseEnum<ConversationSearchScope>(args.scope, ['current', 'all']),
        includeArchived: args.includeArchived === true,
        source: parseEnum<ConversationSearchSource>(args.source, ['ui', 'llm', 'both']),
        roles: Array.isArray(args.roles) ? args.roles.map(String) : undefined,
        matchMode: parseEnum<ConversationMatchMode>(args.matchMode, ['all', 'any']),
        limit: args.limit !== undefined ? Number(args.limit) : undefined,
        maxSessions: args.maxSessions !== undefined ? Number(args.maxSessions) : undefined,
        since: args.since ? String(args.since) : undefined,
        until: args.until ? String(args.until) : undefined,
      })
      log.info(
        {
          requestId,
          event: 'search_context.done',
          ms: Date.now() - t0,
          count: result.hits?.length ?? 0,
        },
        'session::search_context done',
      )
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      }
    } catch (err) {
      log.error(
        {
          requestId,
          event: 'search_context.failed',
          ms: Date.now() - t0,
          err: err instanceof Error ? err.message : String(err),
        },
        'session::search_context failed',
      )
      return {
        content: [
          {
            type: 'text',
            text: err instanceof Error ? err.message : String(err),
          },
        ],
        isError: true,
      }
    }
  }
}

export function registerSearchConversationContextTools(
  registry: ToolRegistry,
  deps: {
    sessions: SessionStore
    memory: ConversationMemory
    prisma?: PrismaService
  },
): void {
  const search = new ConversationContextSearchService(deps.sessions, deps.memory, deps.prisma)
  registry.register(
    {
      ...searchConversationContextTool,
      pluginId: BUILTIN_PLUGIN_ID,
      pluginName: BUILTIN_PLUGIN_NAME,
      source: 'builtin',
    },
    createSearchConversationContextHandler(search),
  )
}
