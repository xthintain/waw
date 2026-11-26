/**
 * The report pane on disk: `.waw/reports/<sessionId>.json`.
 *
 * One file per conversation, next to `.waw/plans` and `.waw/goals`, for the same
 * reason: the pane is state across turns, and a restarted host must be able to
 * answer the desktop before the model touches anything. The file is written
 * whole (tmp + rename) rather than appended — a report block is replaced, never
 * appended to.
 */
import { readdir, readFile, mkdir, writeFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { renameWithRetry } from '../local/atomic-rename.js'
import type { Report } from './types.js'

export const REPORTS_DIR = '.waw/reports'

/** Same rule as plans: a UUID, or `current` outside a run. */
export function sessionKey(id?: string): string {
  return id && /^[a-zA-Z0-9_-]{1,64}$/.test(id) ? id : 'current'
}

export function reportFile(workspaceRoot: string, sessionId?: string): string {
  return join(workspaceRoot, REPORTS_DIR, `${sessionKey(sessionId)}.json`)
}

interface ReportFileBody {
  version: 1
  sessionId: string
  reports: Report[]
}

function readBody(text: string): Report[] {
  try {
    const body = JSON.parse(text) as Partial<ReportFileBody>
    return Array.isArray(body.reports) ? (body.reports as Report[]) : []
  } catch {
    // A half-written or foreign file is not a report; an empty pane is honest.
    return []
  }
}

export async function readReports(workspaceRoot: string, sessionId?: string): Promise<Report[]> {
  try {
    return readBody(await readFile(reportFile(workspaceRoot, sessionId), 'utf8'))
  } catch {
    return []
  }
}

export async function writeReports(
  workspaceRoot: string,
  sessionId: string,
  reports: Report[],
): Promise<void> {
  const file = reportFile(workspaceRoot, sessionId)
  await mkdir(join(file, '..'), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  const body: ReportFileBody = { version: 1, sessionId: sessionKey(sessionId), reports }
  await writeFile(tmp, `${JSON.stringify(body, null, 2)}\n`, 'utf8')
  await renameWithRetry(tmp, file)
}

export async function removeReports(workspaceRoot: string, sessionId: string): Promise<void> {
  try {
    await unlink(reportFile(workspaceRoot, sessionId))
  } catch {
    /* no file is the normal case */
  }
}

/** Every persisted conversation's reports, for the connect-time snapshot. */
export async function listReportFiles(
  workspaceRoot: string,
): Promise<Array<{ sessionId: string; reports: Report[] }>> {
  const dir = join(workspaceRoot, REPORTS_DIR)
  let names: string[]
  try {
    names = await readdir(dir)
  } catch {
    return []
  }
  const rows: Array<{ sessionId: string; reports: Report[] }> = []
  for (const name of names.sort()) {
    if (!name.endsWith('.json')) continue
    try {
      const reports = readBody(await readFile(join(dir, name), 'utf8'))
      if (reports.length === 0) continue
      rows.push({ sessionId: name.slice(0, -'.json'.length), reports })
    } catch {
      // One unreadable file must not hide the rest.
    }
  }
  return rows
}
