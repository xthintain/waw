/**
 * `/reports`: the desktop pane's read path.
 *
 * The pane is written by the BUILT-IN `ui::report` tool, which owns
 * `.waw/reports/<sessionId>.json`; this route only reads those files back. It
 * deliberately does not reach into a module api — the pane is a desktop
 * surface, and a plugin must not be pulled into the shell just to draw it.
 *
 * Loopback only: the files describe the user's local work, and the pane is a
 * local convenience, not a remote service.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { sendJson } from './http-io.js'
import { listReportFiles, readReports } from '../report/store.js'
import { displayOrder } from '../report/service.js'

export interface ReportRouteDeps {
  loopback: boolean
}

function fail(res: ServerResponse, message: string, status = 400): void {
  sendJson(res, status, { ok: false, message })
}

/** True when the request was a report route and has been answered. */
export async function handleReportRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: ReportRouteDeps,
  workspaceRoot: string,
): Promise<boolean> {
  const path = url.pathname.replace(/\/+$/, '')
  if (path !== '/reports') return false
  if (req.method !== 'GET') {
    fail(res, 'method not allowed', 405)
    return true
  }
  if (!deps.loopback) {
    fail(res, 'reports are read from this machine only', 403)
    return true
  }

  const sessionId = url.searchParams.get('sessionId')?.trim()
  if (sessionId) {
    const reports = displayOrder(await readReports(workspaceRoot, sessionId))
    sendJson(res, 200, { ok: true, sessionId, reports })
    return true
  }
  const rows = await listReportFiles(workspaceRoot)
  sendJson(res, 200, {
    ok: true,
    sessions: rows.map((row) => ({
      sessionId: row.sessionId,
      reports: displayOrder(row.reports),
    })),
  })
  return true
}
