/**
 * `/reports` host route: read-only report files under `.waw/reports`.
 *
 * Covers loopback and method gates, session reads, the list view, and that a
 * traversal-looking sessionId is normalized to `current` and can never read a
 * report file outside the workspace root.
 */
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Report } from '../report/types.js'
import { writeReports } from '../report/store.js'
import { handleReportRoutes, type ReportRouteDeps } from './report-routes.js'
import { sendJson } from './http-io.js'

const servers: Array<{ close: () => Promise<void> }> = []
const dirs: string[] = []

function report(id: string, sessionId: string, updatedAt = 1): Report {
  return {
    id,
    sessionId,
    title: `report ${id}`,
    status: 'done',
    createdAt: updatedAt,
    updatedAt,
  }
}

async function harness(options: { loopback?: boolean } = {}): Promise<{
  base: string
  root: string
}> {
  const parent = mkdtempSync(join(tmpdir(), 'waw-report-routes-'))
  dirs.push(parent)
  const root = join(parent, 'workspace')
  mkdirSync(root, { recursive: true })
  const deps: ReportRouteDeps = { loopback: options.loopback ?? true }
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost')
    void handleReportRoutes(req, res, url, deps, root)
      .then((handled) => {
        if (!handled) sendJson(res, 404, { ok: false })
      })
      .catch((err: unknown) => {
        sendJson(res, 500, { ok: false, message: err instanceof Error ? err.message : String(err) })
      })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  servers.push({ close: () => new Promise((resolve) => server.close(() => resolve())) })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return { base: `http://127.0.0.1:${port}`, root }
}

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('reports route', () => {
  it('refuses non-loopback callers and non-GET methods', async () => {
    const remote = await harness({ loopback: false })
    expect((await fetch(`${remote.base}/reports`)).status).toBe(403)

    const local = await harness()
    expect((await fetch(`${local.base}/reports`, { method: 'POST' })).status).toBe(405)
    expect((await fetch(`${local.base}/reports/extra`)).status).toBe(404)
  })

  it('reads one session and lists all persisted sessions', async () => {
    const h = await harness()
    await writeReports(h.root, 's1', [report('r1', 's1', 1)])
    await writeReports(h.root, 's2', [report('r2', 's2', 2), report('r3', 's2', 3)])

    const one = await fetch(`${h.base}/reports?sessionId=s1`)
    expect(one.status).toBe(200)
    expect(await one.json()).toMatchObject({
      ok: true,
      sessionId: 's1',
      reports: [{ id: 'r1', sessionId: 's1' }],
    })

    const all = await fetch(`${h.base}/reports`)
    expect(all.status).toBe(200)
    const body = (await all.json()) as {
      ok: boolean
      sessions: Array<{ sessionId: string; reports: Array<{ id: string }> }>
    }
    expect(body.ok).toBe(true)
    expect(body.sessions.map((row) => row.sessionId)).toEqual(['s1', 's2'])
    expect(body.sessions[1]?.reports.map((row) => row.id)).toEqual(['r3', 'r2'])
  })

  it('normalizes traversal-looking sessionIds and never reads outside .waw/reports', async () => {
    const h = await harness()
    await writeReports(h.root, 'current', [report('inside-current', 'current')])
    await writeReports(h.root, 's1', [report('r1', 's1')])

    // A valid report file just outside the workspace root must stay unreadable.
    const outside = join(h.root, '..', 'outside.json')
    writeFileSync(
      outside,
      JSON.stringify({
        version: 1,
        sessionId: 'outside',
        reports: [report('leaked', 'outside')],
      }),
      'utf8',
    )

    for (const sessionId of ['../../outside', '..\\..\\outside', 's1/../../outside']) {
      const res = await fetch(`${h.base}/reports?sessionId=${encodeURIComponent(sessionId)}`)
      expect(res.status).toBe(200)
      const body = (await res.json()) as { reports: Array<{ id: string }> }
      expect(body.reports.map((row) => row.id)).toEqual(['inside-current'])
    }

    const all = await fetch(`${h.base}/reports`)
    const body = (await all.json()) as { sessions: Array<{ sessionId: string }> }
    expect(body.sessions.map((row) => row.sessionId)).toEqual(['current', 's1'])
  })
})
