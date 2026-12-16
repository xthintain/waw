/**
 * `/design-tree/*`：面板的读取 / 编辑 / 打回路径。
 *
 * 确认由模型工具 `cmd::design::confirm_node` 完成，不在 HTTP 面上；规则（改 tag
 * 会把已确认节点退回 pending）只在 design-tree 的 service 里写一遍，这里只翻译
 * HTTP。模块关掉时
 * 503，而不是假装没有树。响应带整棵树，客户端即使错过 `design_tree_updated`
 * 帧也能立刻收敛。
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
    path !== '/design-tree/update' &&
    path !== '/design-tree/reject' &&
    path !== '/design-tree/run' &&
    path !== '/design-tree/run/cancel' &&
    path !== '/design-tree/verify/cancel'
  ) {
    return false
  }

  const api = deps.api()
  if (!api) {
    sendJson(res, 503, {
      ok: false,
      message:
        'design-tree module is disabled; enable it in /modules to read, edit or reject design nodes',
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

  if (path === '/design-tree/verify/cancel') {
    try {
      const result = await api.cancelVerification(sessionId)
      if (!result.ok) {
        fail(res, result.error ?? 'cancel verification failed', 409)
        return true
      }
      sendJson(res, 200, { ok: true, tree: result.tree ?? null })
    } catch (err) {
      fail(res, err instanceof Error ? err.message : String(err), 500)
    }
    return true
  }

  // Run routes act on the whole tree, not one node.
  if (path === '/design-tree/run' || path === '/design-tree/run/cancel') {
    try {
      const result =
        path === '/design-tree/run'
          ? await api.startExecution(
              {
                ...(typeof body.maxConcurrent === 'number'
                  ? { maxConcurrent: body.maxConcurrent }
                  : {}),
                ...(typeof body.testCommand === 'string' && body.testCommand.trim()
                  ? { testCommand: body.testCommand.trim() }
                  : {}),
                ...(body.allowNonAtomic === true || body.allow_non_atomic === true
                  ? { allowNonAtomic: true }
                  : {}),
              },
              sessionId,
            )
          : await api.cancelExecution(sessionId)
      if (!result.ok) {
        fail(res, result.error ?? 'run failed', 409)
        return true
      }
      sendJson(res, 200, { ok: true, tree: result.tree ?? null })
    } catch (err) {
      fail(res, err instanceof Error ? err.message : String(err), 500)
    }
    return true
  }

  const nodeId = typeof body.nodeId === 'string' ? body.nodeId.trim() : ''
  if (!nodeId) {
    fail(res, 'nodeId required')
    return true
  }

  try {
    if (path === '/design-tree/update') {
      const title = typeof body.title === 'string' ? body.title : undefined
      const tag = typeof body.tag === 'string' ? body.tag : undefined
      const dependsOn = Array.isArray(body.dependsOn)
        ? body.dependsOn.filter((id): id is string => typeof id === 'string')
        : undefined
      if (title === undefined && tag === undefined && dependsOn === undefined) {
        fail(res, 'title, tag or dependsOn required')
        return true
      }
      // Editing a done/awaiting node's plan sends it back to pending in the
      // service — confirmation belongs to the old plan, not this one.
      const result = await api.updateNode(
        {
          nodeId,
          ...(title !== undefined ? { title } : {}),
          ...(tag !== undefined ? { tag } : {}),
          ...(dependsOn !== undefined ? { dependsOn } : {}),
        },
        sessionId,
      )
      if (!result.ok) {
        fail(res, result.error ?? 'update failed', 409)
        return true
      }
      sendJson(res, 200, {
        ok: true,
        tree: result.tree ?? null,
        ...(result.cascaded?.length ? { cascaded: result.cascaded } : {}),
        ...(result.atomicityWarnings?.length
          ? { atomicityWarnings: result.atomicityWarnings }
          : {}),
      })
      return true
    }
    const note = typeof body.note === 'string' ? body.note : undefined
    const result = await api.rejectNode(nodeId, note, sessionId)
    if (!result.ok) {
      fail(res, result.error ?? 'reject failed', 409)
      return true
    }
    sendJson(res, 200, {
      ok: true,
      tree: result.tree ?? null,
      ...(result.cascaded?.length ? { cascaded: result.cascaded } : {}),
    })
    return true
  } catch (err) {
    fail(res, err instanceof Error ? err.message : String(err), 500)
    return true
  }
}
