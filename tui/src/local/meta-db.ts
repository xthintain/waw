/**
 * Metadata-only SQLite cache for desktop / host.
 * Stores project + session list fields — never conversation bodies (those stay in JSONL).
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { SessionMeta } from './history.js'
import { listSessions as listSessionsFromJsonl } from './history.js'

export type MetaProject = {
  id: string
  name: string
  kind: 'local' | 'remote'
  location: string
  pinned: boolean
  archived: boolean
  createdAt: number
}

export type MetaSession = SessionMeta & {
  projectId: string
  pinned: boolean
  archived: boolean
}

const DEFAULT_PROJECT_ID = 'default'

let db: DatabaseSync | null = null
let dbPath = ''

export function metaDbPath(configDir: string): string {
  return join(configDir, 'meta.sqlite')
}

export function openMetaDb(configDir: string): DatabaseSync {
  const path = metaDbPath(configDir)
  if (db && dbPath === path) return db
  db?.close()
  mkdirSync(configDir, { recursive: true })
  db = new DatabaseSync(path)
  dbPath = path
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'local',
      location TEXT NOT NULL DEFAULT '',
      pinned INTEGER NOT NULL DEFAULT 0,
      archived INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL DEFAULT '${DEFAULT_PROJECT_ID}',
      title TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT 0,
      workspace_root TEXT NOT NULL DEFAULT '',
      pinned INTEGER NOT NULL DEFAULT 0,
      archived INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_updated ON sessions(updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_sessions_project ON sessions(project_id);
  `)
  ensureDefaultProject(db)
  return db
}

function ensureDefaultProject(database: DatabaseSync): void {
  const row = database.prepare(`SELECT id FROM projects WHERE id = ?`).get(DEFAULT_PROJECT_ID)
  if (row) return
  database
    .prepare(
      `INSERT INTO projects (id, name, kind, location, pinned, archived, created_at)
       VALUES (?, ?, 'local', ?, 0, 0, ?)`,
    )
    .run(DEFAULT_PROJECT_ID, '默认项目', '', Date.now())
}

function mapProject(row: Record<string, unknown>): MetaProject {
  return {
    id: String(row.id),
    name: String(row.name ?? ''),
    kind: row.kind === 'remote' ? 'remote' : 'local',
    location: String(row.location ?? ''),
    pinned: Number(row.pinned) === 1,
    archived: Number(row.archived) === 1,
    createdAt: Number(row.created_at) || 0,
  }
}

function mapSession(row: Record<string, unknown>): MetaSession {
  return {
    id: String(row.id),
    projectId: String(row.project_id || DEFAULT_PROJECT_ID),
    title: String(row.title ?? ''),
    createdAt: Number(row.created_at) || 0,
    updatedAt: Number(row.updated_at) || 0,
    workspaceRoot: String(row.workspace_root ?? ''),
    pinned: Number(row.pinned) === 1,
    archived: Number(row.archived) === 1,
  }
}

export function listMetaProjects(configDir: string): MetaProject[] {
  const database = openMetaDb(configDir)
  const rows = database
    .prepare(
      `SELECT id, name, kind, location, pinned, archived, created_at
       FROM projects ORDER BY pinned DESC, created_at ASC`,
    )
    .all() as Record<string, unknown>[]
  return rows.map(mapProject)
}

export function upsertMetaProject(configDir: string, project: MetaProject): void {
  const database = openMetaDb(configDir)
  database
    .prepare(
      `INSERT INTO projects (id, name, kind, location, pinned, archived, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         kind = excluded.kind,
         location = excluded.location,
         pinned = excluded.pinned,
         archived = excluded.archived`,
    )
    .run(
      project.id,
      project.name,
      project.kind,
      project.location,
      project.pinned ? 1 : 0,
      project.archived ? 1 : 0,
      project.createdAt,
    )
}

export function deleteMetaProject(configDir: string, id: string): void {
  if (id === DEFAULT_PROJECT_ID) return
  const database = openMetaDb(configDir)
  database
    .prepare(`UPDATE sessions SET project_id = ? WHERE project_id = ?`)
    .run(DEFAULT_PROJECT_ID, id)
  database.prepare(`DELETE FROM projects WHERE id = ?`).run(id)
}

export function listMetaSessions(configDir: string): MetaSession[] {
  const database = openMetaDb(configDir)
  const rows = database
    .prepare(
      `SELECT id, project_id, title, created_at, updated_at, workspace_root, pinned, archived
       FROM sessions ORDER BY pinned DESC, updated_at DESC`,
    )
    .all() as Record<string, unknown>[]
  return rows.map(mapSession)
}

/** Upsert session metadata only (no messages/blocks). Preserves project/pin/archive if omitted. */
export function upsertMetaSession(
  configDir: string,
  meta: SessionMeta,
  extras?: Partial<Pick<MetaSession, 'projectId' | 'pinned' | 'archived'>>,
): void {
  const database = openMetaDb(configDir)
  const existing = database
    .prepare(`SELECT project_id, pinned, archived FROM sessions WHERE id = ?`)
    .get(meta.id) as { project_id?: string; pinned?: number; archived?: number } | undefined

  const projectId = extras?.projectId ?? existing?.project_id ?? DEFAULT_PROJECT_ID
  const pinned = extras?.pinned ?? (existing ? Number(existing.pinned) === 1 : false)
  const archived = extras?.archived ?? (existing ? Number(existing.archived) === 1 : false)

  database
    .prepare(
      `INSERT INTO sessions (id, project_id, title, created_at, updated_at, workspace_root, pinned, archived)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         title = excluded.title,
         created_at = excluded.created_at,
         updated_at = excluded.updated_at,
         workspace_root = excluded.workspace_root,
         project_id = COALESCE(excluded.project_id, sessions.project_id),
         pinned = excluded.pinned,
         archived = excluded.archived`,
    )
    .run(
      meta.id,
      projectId,
      meta.title,
      meta.createdAt,
      meta.updatedAt,
      meta.workspaceRoot,
      pinned ? 1 : 0,
      archived ? 1 : 0,
    )
}

export function patchMetaSession(
  configDir: string,
  id: string,
  patch: Partial<Pick<MetaSession, 'projectId' | 'title' | 'pinned' | 'archived'>>,
): MetaSession | null {
  const database = openMetaDb(configDir)
  const cur = database
    .prepare(
      `SELECT id, project_id, title, created_at, updated_at, workspace_root, pinned, archived
       FROM sessions WHERE id = ?`,
    )
    .get(id) as Record<string, unknown> | undefined
  if (!cur) return null
  const next = mapSession(cur)
  if (patch.projectId !== undefined) next.projectId = patch.projectId
  if (patch.title !== undefined) next.title = patch.title
  if (patch.pinned !== undefined) next.pinned = patch.pinned
  if (patch.archived !== undefined) next.archived = patch.archived
  upsertMetaSession(configDir, next, {
    projectId: next.projectId,
    pinned: next.pinned,
    archived: next.archived,
  })
  return next
}

export function deleteMetaSession(configDir: string, id: string): void {
  openMetaDb(configDir).prepare(`DELETE FROM sessions WHERE id = ?`).run(id)
}

/**
 * Rebuild / refresh session rows from JSONL headers (content never copied).
 * Keeps existing projectId/pinned/archived for known ids.
 */
export async function syncMetaSessionsFromJsonl(configDir: string): Promise<number> {
  openMetaDb(configDir)
  const metas = await listSessionsFromJsonl(configDir)
  for (const meta of metas) {
    upsertMetaSession(configDir, meta)
  }
  // Drop cache rows whose JSONL is gone
  const live = new Set(metas.map((m) => m.id))
  for (const row of listMetaSessions(configDir)) {
    if (!live.has(row.id)) deleteMetaSession(configDir, row.id)
  }
  return metas.length
}

export function closeMetaDb(): void {
  db?.close()
  db = null
  dbPath = ''
}

export { DEFAULT_PROJECT_ID }
