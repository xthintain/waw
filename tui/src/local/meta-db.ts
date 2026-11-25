/**
 * Metadata-only SQLite cache for desktop / host.
 * Stores project + session list fields — never conversation bodies (those stay in JSONL).
 */
import { chmodSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { SessionMeta } from './history.js'
import type { ParallelTask } from '../feed/parallel/types.js'
import { listSessions as listSessionsFromJsonl } from './history.js'
import { parseProjectKind, type ProjectKind } from './project-kind.js'
import { restrictToCurrentUser } from './fs-perms.js'

export type MetaProject = {
  id: string
  name: string
  kind: ProjectKind
  location: string
  pinned: boolean
  archived: boolean
  createdAt: number
}

export type MetaSession = SessionMeta & {
  projectId: string
  pinned: boolean
  archived: boolean
  /** Last finished run average generation speed (tok/s); null if never measured. */
  avgTokPerSec: number | null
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
      archived INTEGER NOT NULL DEFAULT 0,
      avg_tok_per_sec REAL,
      kind TEXT,
      parent_id TEXT,
      parallel_json TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_updated ON sessions(updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_sessions_project ON sessions(project_id);
    CREATE TABLE IF NOT EXISTS ssh_profile (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      profile_json TEXT NOT NULL DEFAULT '{}',
      passphrase TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS ssh_hosts (
      alias TEXT PRIMARY KEY,
      host_name TEXT,
      user_name TEXT,
      port INTEGER,
      identity_file TEXT,
      verified INTEGER NOT NULL DEFAULT 0,
      last_seen_at INTEGER NOT NULL DEFAULT 0,
      last_ok_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_ssh_hosts_verified ON ssh_hosts(verified DESC, last_seen_at DESC);
    -- Desktop-owned state that must survive the webview (model catalog, per-
    -- session model bindings). It lives here, not in localStorage, so clearing
    -- site data or reinstalling the shell no longer loses the user's API keys.
    CREATE TABLE IF NOT EXISTS app_state (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    -- Workspace binding per conversation. In-memory bindings reset on every
    -- host restart; this table is what the host hydrates from at boot so a
    -- conversation keeps pointing at its project after a reload.
    CREATE TABLE IF NOT EXISTS session_workspace (
      session_id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      root TEXT NOT NULL,
      ssh_host TEXT,
      updated_at INTEGER NOT NULL
    );
  `)
  ensureDefaultProject(db)
  ensureSessionColumns(db)
  try {
    chmodSync(path, 0o600)
  } catch {
    /* ignore */
  }
  // The mode bits above do nothing on Windows; this db holds app_state (API keys).
  restrictToCurrentUser(path)
  return db
}

function ensureSessionColumns(database: DatabaseSync): void {
  const cols = database.prepare(`PRAGMA table_info(sessions)`).all() as { name?: string }[]
  const names = new Set(cols.map((c) => String(c.name ?? '')))
  if (!names.has('avg_tok_per_sec')) {
    database.exec(`ALTER TABLE sessions ADD COLUMN avg_tok_per_sec REAL`)
  }
  // Parallel children: `kind`/`parent_id` keep them out of the top-level list,
  // `parallel_json` carries the structured record the tray renders.
  if (!names.has('kind')) database.exec(`ALTER TABLE sessions ADD COLUMN kind TEXT`)
  if (!names.has('parent_id')) database.exec(`ALTER TABLE sessions ADD COLUMN parent_id TEXT`)
  if (!names.has('parallel_json'))
    database.exec(`ALTER TABLE sessions ADD COLUMN parallel_json TEXT`)
  database.exec(
    `CREATE INDEX IF NOT EXISTS idx_sessions_parent ON sessions(parent_id, updated_at DESC)`,
  )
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
    kind: parseProjectKind(row.kind),
    location: String(row.location ?? ''),
    pinned: Number(row.pinned) === 1,
    archived: Number(row.archived) === 1,
    createdAt: Number(row.created_at) || 0,
  }
}

function mapSession(row: Record<string, unknown>): MetaSession {
  const rawAvg = row.avg_tok_per_sec
  const avgTokPerSec =
    typeof rawAvg === 'number' && Number.isFinite(rawAvg)
      ? rawAvg
      : rawAvg != null && rawAvg !== '' && Number.isFinite(Number(rawAvg))
        ? Number(rawAvg)
        : null
  const kind = row.kind === 'parallel' || row.kind === 'main' ? row.kind : undefined
  const parentId =
    row.parent_id != null && String(row.parent_id) !== '' ? String(row.parent_id) : undefined
  let parallel: ParallelTask | undefined
  if (row.parallel_json != null && String(row.parallel_json) !== '') {
    try {
      const parsed = JSON.parse(String(row.parallel_json)) as unknown
      if (parsed && typeof parsed === 'object') parallel = parsed as ParallelTask
    } catch {
      /* a corrupt cache row falls back to the JSONL header */
    }
  }
  return {
    id: String(row.id),
    projectId: String(row.project_id || DEFAULT_PROJECT_ID),
    title: String(row.title ?? ''),
    createdAt: Number(row.created_at) || 0,
    updatedAt: Number(row.updated_at) || 0,
    workspaceRoot: String(row.workspace_root ?? ''),
    pinned: Number(row.pinned) === 1,
    archived: Number(row.archived) === 1,
    avgTokPerSec,
    ...(kind ? { kind } : {}),
    ...(parentId ? { parentId } : {}),
    ...(parallel ? { parallel } : {}),
  }
}

const SESSION_SELECT = `id, project_id, title, created_at, updated_at, workspace_root, pinned, archived, avg_tok_per_sec, kind, parent_id, parallel_json`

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
      `SELECT ${SESSION_SELECT}
       FROM sessions ORDER BY pinned DESC, updated_at DESC`,
    )
    .all() as Record<string, unknown>[]
  return rows.map(mapSession)
}

/** Upsert session metadata only (no messages/blocks). Preserves project/pin/archive/avg if omitted. */
export function upsertMetaSession(
  configDir: string,
  meta: SessionMeta,
  extras?: Partial<Pick<MetaSession, 'projectId' | 'pinned' | 'archived' | 'avgTokPerSec'>>,
): void {
  const database = openMetaDb(configDir)
  const existing = database
    .prepare(`SELECT project_id, pinned, archived, avg_tok_per_sec FROM sessions WHERE id = ?`)
    .get(meta.id) as
    | { project_id?: string; pinned?: number; archived?: number; avg_tok_per_sec?: number | null }
    | undefined

  const projectId = extras?.projectId ?? existing?.project_id ?? DEFAULT_PROJECT_ID
  const pinned = extras?.pinned ?? (existing ? Number(existing.pinned) === 1 : false)
  const archived = extras?.archived ?? (existing ? Number(existing.archived) === 1 : false)
  const avgTokPerSec =
    extras?.avgTokPerSec !== undefined
      ? extras.avgTokPerSec
      : existing?.avg_tok_per_sec != null && Number.isFinite(Number(existing.avg_tok_per_sec))
        ? Number(existing.avg_tok_per_sec)
        : null

  database
    .prepare(
      `INSERT INTO sessions (id, project_id, title, created_at, updated_at, workspace_root, pinned, archived, avg_tok_per_sec, kind, parent_id, parallel_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         title = excluded.title,
         created_at = excluded.created_at,
         updated_at = excluded.updated_at,
         workspace_root = excluded.workspace_root,
         project_id = COALESCE(excluded.project_id, sessions.project_id),
         pinned = excluded.pinned,
         archived = excluded.archived,
         avg_tok_per_sec = excluded.avg_tok_per_sec,
         kind = COALESCE(excluded.kind, sessions.kind),
         parent_id = COALESCE(excluded.parent_id, sessions.parent_id),
         parallel_json = COALESCE(excluded.parallel_json, sessions.parallel_json)`,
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
      avgTokPerSec,
      meta.kind ?? null,
      meta.parentId ?? null,
      meta.parallel ? JSON.stringify(meta.parallel) : null,
    )
}

/** Children of one main session, newest first — the desktop's parallel tray. */
export function listChildMetaSessions(configDir: string, parentId: string): MetaSession[] {
  const database = openMetaDb(configDir)
  const rows = database
    .prepare(
      `SELECT ${SESSION_SELECT} FROM sessions
       WHERE parent_id = ? ORDER BY created_at ASC`,
    )
    .all(parentId) as Record<string, unknown>[]
  return rows.map(mapSession)
}

export function patchMetaSession(
  configDir: string,
  id: string,
  patch: Partial<Pick<MetaSession, 'projectId' | 'title' | 'pinned' | 'archived' | 'avgTokPerSec'>>,
): MetaSession | null {
  const database = openMetaDb(configDir)
  const cur = database.prepare(`SELECT ${SESSION_SELECT} FROM sessions WHERE id = ?`).get(id) as
    Record<string, unknown> | undefined
  // Desktop often patches projectId right after /new-session, before any JSONL
  // write. Create a stub row so the bind sticks instead of 404 → default project.
  if (!cur) {
    const now = Date.now()
    const stub: SessionMeta = {
      id,
      title: patch.title ?? '新会话',
      createdAt: now,
      updatedAt: now,
      workspaceRoot: '',
    }
    upsertMetaSession(configDir, stub, {
      projectId: patch.projectId ?? DEFAULT_PROJECT_ID,
      pinned: patch.pinned ?? false,
      archived: patch.archived ?? false,
      avgTokPerSec: patch.avgTokPerSec ?? null,
    })
    const created = database
      .prepare(`SELECT ${SESSION_SELECT} FROM sessions WHERE id = ?`)
      .get(id) as Record<string, unknown> | undefined
    return created ? mapSession(created) : null
  }
  const next = mapSession(cur)
  if (patch.projectId !== undefined) next.projectId = patch.projectId
  if (patch.title !== undefined) next.title = patch.title
  if (patch.pinned !== undefined) next.pinned = patch.pinned
  if (patch.archived !== undefined) next.archived = patch.archived
  if (patch.avgTokPerSec !== undefined) next.avgTokPerSec = patch.avgTokPerSec
  upsertMetaSession(configDir, next, {
    projectId: next.projectId,
    pinned: next.pinned,
    archived: next.archived,
    avgTokPerSec: next.avgTokPerSec,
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

/** Desktop SSH profile + key passphrase (plaintext in local meta.sqlite, mode 600). */
export type SshProfileRow = {
  profile: Record<string, unknown>
  passphrase: string
  updatedAt: number
}

export type SshHostRow = {
  alias: string
  hostName: string | null
  user: string | null
  port: number | null
  identityFile: string | null
  verified: boolean
  lastSeenAt: number
  lastOkAt: number | null
}

export function getSshProfile(configDir: string): SshProfileRow | null {
  const database = openMetaDb(configDir)
  const row = database
    .prepare(`SELECT profile_json, passphrase, updated_at FROM ssh_profile WHERE id = 1`)
    .get() as { profile_json?: string; passphrase?: string; updated_at?: number } | undefined
  if (!row) return null
  let profile: Record<string, unknown> = {}
  try {
    profile = JSON.parse(String(row.profile_json || '{}')) as Record<string, unknown>
  } catch {
    profile = {}
  }
  return {
    profile,
    passphrase: String(row.passphrase ?? ''),
    updatedAt: Number(row.updated_at) || 0,
  }
}

export function upsertSshProfile(
  configDir: string,
  input: { profile?: Record<string, unknown>; passphrase?: string },
): SshProfileRow {
  const database = openMetaDb(configDir)
  const cur = getSshProfile(configDir)
  const profile = input.profile ?? cur?.profile ?? {}
  const passphrase = input.passphrase !== undefined ? input.passphrase : (cur?.passphrase ?? '')
  const updatedAt = Date.now()
  database
    .prepare(
      `INSERT INTO ssh_profile (id, profile_json, passphrase, updated_at)
       VALUES (1, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         profile_json = excluded.profile_json,
         passphrase = excluded.passphrase,
         updated_at = excluded.updated_at`,
    )
    .run(JSON.stringify(profile), passphrase, updatedAt)
  return { profile, passphrase, updatedAt }
}

function mapSshHost(row: Record<string, unknown>): SshHostRow {
  return {
    alias: String(row.alias),
    hostName: row.host_name != null && row.host_name !== '' ? String(row.host_name) : null,
    user: row.user_name != null && row.user_name !== '' ? String(row.user_name) : null,
    port: row.port != null && row.port !== '' ? Number(row.port) : null,
    identityFile:
      row.identity_file != null && row.identity_file !== '' ? String(row.identity_file) : null,
    verified: Number(row.verified) === 1,
    lastSeenAt: Number(row.last_seen_at) || 0,
    lastOkAt: row.last_ok_at != null ? Number(row.last_ok_at) : null,
  }
}

export function listSshHosts(configDir: string): SshHostRow[] {
  const database = openMetaDb(configDir)
  const rows = database
    .prepare(
      `SELECT alias, host_name, user_name, port, identity_file, verified, last_seen_at, last_ok_at
       FROM ssh_hosts
       ORDER BY verified DESC, last_seen_at DESC, alias ASC`,
    )
    .all() as Record<string, unknown>[]
  return rows.map(mapSshHost)
}

export function upsertSshHosts(
  configDir: string,
  hosts: Array<{
    alias: string
    hostName?: string | null
    user?: string | null
    port?: number | null
    identityFile?: string | null
  }>,
): SshHostRow[] {
  const database = openMetaDb(configDir)
  const now = Date.now()
  const stmt = database.prepare(
    `INSERT INTO ssh_hosts (alias, host_name, user_name, port, identity_file, verified, last_seen_at, last_ok_at)
     VALUES (?, ?, ?, ?, ?, 0, ?, NULL)
     ON CONFLICT(alias) DO UPDATE SET
       host_name = excluded.host_name,
       user_name = excluded.user_name,
       port = excluded.port,
       identity_file = excluded.identity_file,
       last_seen_at = excluded.last_seen_at`,
  )
  for (const host of hosts) {
    const alias = String(host.alias || '').trim()
    if (!alias) continue
    stmt.run(
      alias,
      host.hostName ?? null,
      host.user ?? null,
      host.port ?? null,
      host.identityFile ?? null,
      now,
    )
  }
  return listSshHosts(configDir)
}

/** Mark a Host as verified after a successful SSH/RPC probe. */
export function markSshHostVerified(configDir: string, alias: string): void {
  const name = String(alias || '').trim()
  if (!name) return
  const database = openMetaDb(configDir)
  const now = Date.now()
  database
    .prepare(
      `INSERT INTO ssh_hosts (alias, host_name, user_name, port, identity_file, verified, last_seen_at, last_ok_at)
       VALUES (?, NULL, NULL, NULL, NULL, 1, ?, ?)
       ON CONFLICT(alias) DO UPDATE SET
         verified = 1,
         last_ok_at = excluded.last_ok_at,
         last_seen_at = excluded.last_seen_at`,
    )
    .run(name, now, now)
}

/**
 * Small durable values owned by the desktop (`llm-hub`, `session-models`, …).
 * The value is an opaque string: the writer decides how to encode it.
 */
export function getAppState(configDir: string, key: string): string | null {
  const database = openMetaDb(configDir)
  const row = database.prepare(`SELECT value FROM app_state WHERE key = ?`).get(key) as
    { value?: unknown } | undefined
  return row?.value === undefined ? null : String(row.value)
}

export function putAppState(configDir: string, key: string, value: string): void {
  const database = openMetaDb(configDir)
  database
    .prepare(
      `INSERT INTO app_state (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .run(key, value, Date.now())
}

export function deleteAppState(configDir: string, key: string): void {
  const database = openMetaDb(configDir)
  database.prepare(`DELETE FROM app_state WHERE key = ?`).run(key)
}

export type WorkspaceBindingRow = {
  sessionId: string
  kind: 'local' | 'remote'
  root: string
  sshHost: string | null
  updatedAt: number
}

/** Every persisted binding, newest first. The host hydrates its in-memory map from this. */
export function listWorkspaceBindings(configDir: string): WorkspaceBindingRow[] {
  const database = openMetaDb(configDir)
  const rows = database
    .prepare(
      `SELECT session_id, kind, root, ssh_host, updated_at
       FROM session_workspace ORDER BY updated_at DESC`,
    )
    .all() as Record<string, unknown>[]
  return rows.map((row) => ({
    sessionId: String(row.session_id),
    kind: row.kind === 'remote' ? 'remote' : 'local',
    root: String(row.root ?? ''),
    sshHost: row.ssh_host === null || row.ssh_host === undefined ? null : String(row.ssh_host),
    updatedAt: Number(row.updated_at) || 0,
  }))
}

export function putWorkspaceBinding(configDir: string, row: WorkspaceBindingRow): void {
  const database = openMetaDb(configDir)
  database
    .prepare(
      `INSERT INTO session_workspace (session_id, kind, root, ssh_host, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(session_id) DO UPDATE SET
         kind = excluded.kind,
         root = excluded.root,
         ssh_host = excluded.ssh_host,
         updated_at = excluded.updated_at`,
    )
    .run(row.sessionId, row.kind, row.root, row.sshHost, row.updatedAt || Date.now())
}

export function deleteWorkspaceBinding(configDir: string, sessionId: string): void {
  const database = openMetaDb(configDir)
  database.prepare(`DELETE FROM session_workspace WHERE session_id = ?`).run(sessionId)
}

export function closeMetaDb(): void {
  db?.close()
  db = null
  dbPath = ''
}

export { DEFAULT_PROJECT_ID }
