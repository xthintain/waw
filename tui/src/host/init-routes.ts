/**
 * `GET /init/scan` — `/init` 面板的数据源。
 *
 * 扫描是只读的，但它能读工作区之外的路径，所以 `path` 必须解析到
 * `workspaceRoot` 之内（含根目录本身）；越界直接 400，而不是让 UI
 * 以为「这个目录是空的」。深度限制在 1–4，避免把整个 vendor 树拖进来。
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { sendJson } from './http-io.js'
import { scanProject } from './init-scan.js'

export interface InitRouteDeps {
  workspaceRoot: string
}

function insideWorkspace(root: string, target: string): boolean {
  const rel = path.relative(root, target)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

export async function handleInitRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: InitRouteDeps,
): Promise<boolean> {
  const pathname = url.pathname.replace(/\/+$/, '') || '/'
  if (pathname !== '/init/scan') return false

  if (req.method !== 'GET') {
    sendJson(res, 405, { ok: false, message: 'GET only' })
    return true
  }

  const root = path.resolve(deps.workspaceRoot)
  const requested = (url.searchParams.get('path') ?? '').trim()
  const target = path.resolve(root, requested || '.')
  if (!insideWorkspace(root, target)) {
    sendJson(res, 400, { ok: false, message: `path outside workspace: ${requested}` })
    return true
  }

  const rawDepth = Number(url.searchParams.get('depth') ?? '2')
  const depth = Number.isFinite(rawDepth)
    ? Math.min(4, Math.max(1, Math.trunc(rawDepth)))
    : 2

  try {
    const scan = await scanProject(target, { depth })
    sendJson(res, 200, { ok: true, scan })
  } catch (err) {
    sendJson(res, 500, {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
    })
  }
  return true
}
