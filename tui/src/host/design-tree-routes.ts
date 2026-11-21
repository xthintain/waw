/**
 * `/design-tree/*`：面板的确认 / 打回路径。
 *
 * 规则（谁能从 awaiting_confirmation 变成 done）只在 design-tree 的 service
 * 里写一遍；这里只翻译 HTTP。模块关掉时 503，而不是假装没有树。响应带整棵树，
 * 客户端即使错过 `design_tree_updated` 帧也能立刻收敛。
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { BodyTooLargeError, readJsonObject, sendJson } from './http-io.js'
import type { DesignService } from '../plugins/design-tree/service.js'

const MAX_BODY = 1 << 20

export interface DesignTreeRouteDeps {
  api: () => DesignService | undefined
  currentSessionId: () => string | undefined
}

function fail(res: ServerResponse, message: string, status = 400): void {
  sendJson(res, status, { ok: false, message })
}

async function readBody(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<Record<string, unknown> | undefined> {
  try {
    const body = await readJsonObject(req, MAX_BODY)
    if (!body) fail(res, 'body must be a JSON object')
    return body
  } catch (err) {
    if (err instanceof BodyTooLargeError) {
      fail(res, err.message, 413)
      return undefined
    }
    throw err
  }
}

function sessionOf(body: Record<string, unknown>, deps: DesignTreeRouteDeps): string {
  const fromBody = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
  return fromBody || (deps.currentSessionId() ?? '').trim()
}

export async function handleDesignTreeRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: DesignTreeRouteDeps,
): Promise<boolean> {
  const path = url.pathname.replace(/\/+$/, '')
  if (
    path !== '/design-tree' &&
    path !== '/design-tree/confirm' &&
    path !== '/design-tree/reject'
  ) {
    return false
  }

  const api = deps.api()
  if (!api) {
    sendJson(res, 503, {
      ok: false,
      message:
        'design-tree module is disabled; enable it in /modules to read or confirm design nodes',
    })
    return true
  }

  if (path === '/design-tree' && req.method === 'GET') {
    const sessionId = (url.searchParams.get('sessionId') ?? '').trim() || deps.currentSessionId()
    if (!sessionId) {
      fail(res, 'sessionId required: no current session and none supplied')
      return true
    }
    try {
      const tree = await api.read(sessionId)
      sendJson(res, 200, { ok: true, tree: tree && tree.status !== 'cleared' ? tree : null })
    } catch (err) {
      fail(res, err instanceof Error ? err.message : String(err), 500)
    }
    return true
  }

  if (req.method !== 'POST') {
    fail(res, 'method not allowed', 405)
    return true
  }

  const body = await readBody(req, res)
  if (!body) return true
  const sessionId = sessionOf(body, deps)
  if (!sessionId) {
    fail(res, 'sessionId required: no current session and none supplied')
    return true
  }
  const nodeId = typeof body.nodeId === 'string' ? body.nodeId.trim() : ''
  if (!nodeId) {
    fail(res, 'nodeId required')
    return true
  }

  try {
    if (path === '/design-tree/confirm') {
      const result = await api.confirmNode(nodeId, sessionId)
      if (!result.ok) {
        fail(res, result.error ?? 'confirm failed', 409)
        return true
      }
      sendJson(res, 200, { ok: true, tree: result.tree ?? null })
      return true
    }
    const note = typeof body.note === 'string' ? body.note : undefined
    const result = await api.rejectNode(nodeId, note, sessionId)
    if (!result.ok) {
      fail(res, result.error ?? 'reject failed', 409)
      return true
    }
    sendJson(res, 200, { ok: true, tree: result.tree ?? null })
    return true
  } catch (err) {
    fail(res, err instanceof Error ? err.message : String(err), 500)
    return true
  }
}
