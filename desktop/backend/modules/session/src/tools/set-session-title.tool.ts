// 会话标题：默认占位 + 模型通过 session::set_title 设定。
import type { CallToolResult, ToolDefinition } from '@desktop/shared-types'
import type { SessionStore } from '../session-store'
import type { ToolHandler, ToolRegistry } from '@desktop/shared/tools/tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from '@desktop/shared/tools/builtin-ids'
import { emitSessionUpdated } from '../session-event-bus'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('set-session-title', 'tool', 'basic')

export const DEFAULT_SESSION_TITLE = '新会话'
export const SESSION_TITLE_MAX_LEN = 40

export function isDefaultSessionTitle(title: string | undefined | null): boolean {
  const t = (title ?? '').trim()
  return !t || t === DEFAULT_SESSION_TITLE
}

export function normalizeSessionTitle(raw: unknown): string | { error: string } {
  if (typeof raw !== 'string') return { error: 'title must be a string' }
  const t = raw.replace(/\s+/g, ' ').trim()
  if (!t) return { error: 'title must not be empty' }
  if (t === DEFAULT_SESSION_TITLE) return { error: 'title must not be the default placeholder' }
  return t.slice(0, SESSION_TITLE_MAX_LEN)
}

export const setSessionTitleTool: ToolDefinition = {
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
}

export function registerSetSessionTitleTool(registry: ToolRegistry, sessions: SessionStore): void {
  const handler: ToolHandler = async (args, ctx) => {
    const requestId = ctx.requestId
    log.info(
      {
        requestId,
        event: 'set_session_title.start',
        title: args.title !== undefined ? String(args.title) : undefined,
      },
      'session::set_title start',
    )
    const t0 = Date.now()
    if (!ctx.sessionId || !ctx.userId) {
      return { content: [{ type: 'text', text: 'session context required' }], isError: true }
    }
    const normalized = normalizeSessionTitle(args.title)
    if (typeof normalized !== 'string') {
      log.warn(
        {
          requestId,
          event: 'set_session_title.failed',
          ms: Date.now() - t0,
          reason: normalized.error,
        },
        'session::set_title invalid title',
      )
      return { content: [{ type: 'text', text: normalized.error }], isError: true }
    }
    const rec = await sessions.get(ctx.userId, ctx.sessionId)
    if (!rec) {
      log.warn(
        {
          requestId,
          event: 'set_session_title.failed',
          ms: Date.now() - t0,
          reason: 'session not found',
        },
        'session::set_title session not found',
      )
      return { content: [{ type: 'text', text: 'session not found' }], isError: true }
    }
    await sessions.rename(ctx.userId, ctx.sessionId, normalized)
    emitSessionUpdated({ sessionId: ctx.sessionId, title: normalized, userId: ctx.userId })
    const result: CallToolResult = {
      content: [{ type: 'text', text: JSON.stringify({ ok: true, title: normalized }) }],
    }
    log.info(
      { requestId, event: 'set_session_title.done', ms: Date.now() - t0, title: normalized },
      'session::set_title done',
    )
    return result
  }

  registry.register(
    {
      ...setSessionTitleTool,
      pluginId: BUILTIN_PLUGIN_ID,
      pluginName: BUILTIN_PLUGIN_NAME,
      source: 'builtin',
    },
    handler,
  )
}

/** 注入 system：仅当标题仍为默认占位。 */
export function buildSessionTitleNudge(sessionTitle: string | undefined): string | null {
  if (!isDefaultSessionTitle(sessionTitle)) return null
  return `## 会话标题\n- 当前侧栏标题仍是默认「${DEFAULT_SESSION_TITLE}」。\n- 请在本轮尽早 function-call \`session::set_title\`，用简短中文标题概括用户意图（≤${SESSION_TITLE_MAX_LEN} 字，勿用默认占位名）。\n- 只需设定一次；之后无需重复调用。`
}
