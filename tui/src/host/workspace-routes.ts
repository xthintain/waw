import { type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdir, stat } from 'node:fs/promises'

import { hasControlCharacters, readJson, sendJson } from './http-io.js'
import { resolveLocalLocation } from './workspace-path.js'

import {
  localWorkspace,
  parseRemoteLocation,
  setSessionWorkspace,
} from '../agent/session-workspace.js'

import { discoverLocalSsh } from './ssh-discover.js'

import { deleteSessionFile } from '../local/history.js'
import { parseProjectKind } from '../local/project-kind.js'

import {
  deleteMetaProject,
  deleteMetaSession,
  getSshProfile,
  listChildMetaSessions,
  listMetaProjects,
  listMetaSessions,
  listSshHosts,
  markSshHostVerified,
  patchMetaSession,
  syncMetaSessionsFromJsonl,
  upsertMetaProject,
  upsertSshHosts,
  upsertSshProfile,
  type MetaProject,
} from '../local/meta-db.js'

import { hydrateBridgePassphrase } from './bridge.js'
import type { HostDeps } from './host-deps.js'

/**
 * A destination handed to the SSH bridge. Reject option injection (a leading
 * `-` would become an ssh flag), whitespace/control characters, and anything
 * outside the hostname/user/IPv6 charset.
 */
function parseRemoteHost(value: unknown): string | null {
  if (typeof value !== 'string') return null
  if (hasControlCharacters(value) || /\s/.test(value)) return null
  const host = value.trim()
  if (!host || host.startsWith('-')) return null
  if (!/^[A-Za-z0-9._@:[\]]+$/.test(host)) return null
  return host
}

export async function handleWorkspaceRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: HostDeps,
  opts: { loopback?: boolean } = {},
): Promise<boolean> {
  if (opts.loopback === false) {
    sendJson(res, 403, { ok: false, message: 'loopback only' })
    return true
  }
  const { session, configDir, loadRemoteBridge } = deps
  const path = url.pathname.replace(/\/+$/, '') || '/'
  const feed = session.feed
  if (req.method === 'GET' && path === '/sessions') {
    // Metadata only (SQLite). Bodies stay in JSONL until POST /resume.
    try {
      let sessions = listMetaSessions(configDir)
      if (sessions.length === 0) {
        await syncMetaSessionsFromJsonl(configDir)
        sessions = listMetaSessions(configDir)
      }
      // A parallel child is not a top-level conversation; the tray fetches it
      // by parent through /parallel.
      sendJson(res, 200, { sessions: sessions.filter((s) => !s.parentId) })
    } catch {
      const sessions = (await feed.sessions?.()) ?? []
      sendJson(res, 200, { sessions })
    }
    return true
  }

  if (req.method === 'GET' && path === '/projects') {
    sendJson(res, 200, { projects: listMetaProjects(configDir) })
    return true
  }

  if (req.method === 'POST' && path === '/workspace') {
    const body = (await readJson(req)) as { location?: string | null; sessionId?: string | null }
    // 工作区按会话绑定：缺 sessionId 只影响默认桶，不再改写别的会话。
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
    const location = typeof body.location === 'string' ? body.location.trim() : ''
    if (!location) {
      setSessionWorkspace(sessionId, null)
      sendJson(res, 200, { ok: true, workspace: null })
      return true
    }
    const workspace = parseRemoteLocation(location)
    if (!workspace) {
      // A local project names its directory outright. Binding it here is what
      // makes the sidebar's project selection reach the conversation's tools:
      // without it every conversation ran in the host's own cwd.
      const local = resolveLocalLocation(location)
      if (!local) {
        sendJson(res, 400, {
          ok: false,
          message:
            '工作区须为 ssh://主机别名/绝对路径（Windows 为 ssh://主机/C:/…）、本机绝对路径，或相对 ~/projects 的路径（如 my-app）',
        })
        return true
      }
      if (local.create) await mkdir(local.root, { recursive: true })
      const st = await stat(local.root).catch(() => null)
      if (!st?.isDirectory()) {
        sendJson(res, 400, { ok: false, message: `目录不可用：${local.root}` })
        return true
      }
      const bound = localWorkspace(local.root)
      setSessionWorkspace(sessionId, bound)
      sendJson(res, 200, { ok: true, workspace: bound })
      return true
    }
    setSessionWorkspace(sessionId, workspace)
    // Comfort: pre-open the RPC pipe so the first tool call skips cold SSH.
    void loadRemoteBridge()
      .then((bridge) => {
        bridge.warmRemoteAgent?.(workspace)
      })
      .catch(() => undefined)
    sendJson(res, 200, { ok: true, workspace })
    return true
  }

  if (req.method === 'GET' && path === '/ssh/discover') {
    try {
      const scanned = discoverLocalSsh()
      // Persist every Host from ~/.ssh/config so desktop can recall them offline.
      const stored = upsertSshHosts(
        configDir,
        scanned.hosts.map((h) => ({
          alias: h.alias,
          hostName: h.hostName,
          user: h.user,
          port: h.port,
          identityFile: h.identityFile,
        })),
      )
      const verified = new Map(stored.map((h) => [h.alias, h.verified]))
      const hosts = scanned.hosts.map((h) => ({
        ...h,
        verified: verified.get(h.alias) === true,
      }))
      void hydrateBridgePassphrase(configDir)
      sendJson(res, 200, { ok: true, ...scanned, hosts, knownHosts: stored })
    } catch (err) {
      sendJson(res, 500, {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
        hosts: [],
        keys: [],
        warnings: [],
      })
    }
    return true
  }

  if (req.method === 'GET' && path === '/ssh/settings') {
    try {
      const row = getSshProfile(configDir)
      void hydrateBridgePassphrase(configDir)
      // Never return the unlock secret itself: the desktop only needs to know
      // whether one is stored (so a blank field can leave it alone).
      sendJson(res, 200, {
        ok: true,
        profile: row?.profile ?? null,
        hasPassphrase: Boolean(row?.passphrase),
        updatedAt: row?.updatedAt ?? 0,
        hosts: listSshHosts(configDir),
      })
    } catch (err) {
      sendJson(res, 500, {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      })
    }
    return true
  }

  if (req.method === 'POST' && path === '/ssh/settings') {
    const body = (await readJson(req)) as {
      profile?: Record<string, unknown>
      passphrase?: string
    }
    try {
      // A blank passphrase means "leave the stored secret alone": desktop
      // auto-save sends the form state even when it never hydrated the secret.
      const nextPassphrase =
        typeof body.passphrase === 'string' && body.passphrase.trim().length > 0
          ? body.passphrase
          : undefined
      const row = upsertSshProfile(configDir, {
        profile: body.profile,
        ...(nextPassphrase !== undefined ? { passphrase: nextPassphrase } : {}),
      })
      const bridge = await loadRemoteBridge()
      bridge.setSshPassphrase?.(row.passphrase)
      sendJson(res, 200, {
        ok: true,
        profile: row.profile,
        updatedAt: row.updatedAt,
        hosts: listSshHosts(configDir),
      })
    } catch (err) {
      sendJson(res, 500, {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      })
    }
    return true
  }

  // Push unlock secret to bridge and always persist (desktop auto-saves).
  // A blank value keeps the stored secret: new windows never have the plaintext
  // (GET /ssh/settings returns only hasPassphrase).
  if (req.method === 'POST' && path === '/ssh/passphrase') {
    const body = (await readJson(req)) as { passphrase?: string }
    const value = typeof body.passphrase === 'string' ? body.passphrase : ''
    if (value.trim().length === 0) {
      sendJson(res, 200, { ok: true })
      return true
    }
    try {
      upsertSshProfile(configDir, { passphrase: value })
      const bridge = await loadRemoteBridge()
      bridge.setSshPassphrase?.(value)
      sendJson(res, 200, { ok: true })
    } catch (err) {
      sendJson(res, 500, {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      })
    }
    return true
  }

  if (req.method === 'POST' && path === '/remote/home') {
    const body = (await readJson(req)) as { host?: string; passphrase?: string }
    const host = parseRemoteHost(body.host)
    if (!host) {
      sendJson(res, 400, { ok: false, message: 'invalid host' })
      return true
    }
    try {
      const bridge = await loadRemoteBridge()
      if (typeof body.passphrase === 'string') {
        upsertSshProfile(configDir, { passphrase: body.passphrase })
        bridge.setSshPassphrase?.(body.passphrase)
      }
      const home = await bridge.remoteHomeDir(host)
      markSshHostVerified(configDir, host)
      sendJson(res, 200, { ok: true, home })
    } catch (err) {
      sendJson(res, 500, {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      })
    }
    return true
  }

  if (req.method === 'POST' && path === '/remote/drives') {
    // Windows keeps each drive as its own root; a browser that only knows `C:/`
    // cannot even list `D:/`. POSIX hosts answer with an empty list.
    const body = (await readJson(req)) as { host?: string; passphrase?: string }
    const host = parseRemoteHost(body.host)
    if (!host) {
      sendJson(res, 400, { ok: false, message: 'invalid host' })
      return true
    }
    try {
      const bridge = await loadRemoteBridge()
      if (typeof body.passphrase === 'string') {
        upsertSshProfile(configDir, { passphrase: body.passphrase })
        bridge.setSshPassphrase?.(body.passphrase)
      }
      const drives = (await bridge.remoteDrives?.(host)) ?? []
      sendJson(res, 200, { ok: true, drives })
    } catch (err) {
      sendJson(res, 500, {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      })
    }
    return true
  }

  if (req.method === 'POST' && path === '/remote/list-dir') {
    const body = (await readJson(req)) as { host?: string; path?: string; passphrase?: string }
    // An empty path means "wherever browsing starts on that host": the bridge
    // picks `/` or `C:/` from the remote OS it probed.
    const dir = typeof body.path === 'string' ? body.path.trim() : ''
    const host = parseRemoteHost(body.host)
    if (!host) {
      sendJson(res, 400, { ok: false, message: 'invalid host' })
      return true
    }
    try {
      const bridge = await loadRemoteBridge()
      if (typeof body.passphrase === 'string') {
        upsertSshProfile(configDir, { passphrase: body.passphrase })
        bridge.setSshPassphrase?.(body.passphrase)
      }
      const entries = await bridge.listRemoteDirectory(host, dir)
      markSshHostVerified(configDir, host)
      sendJson(res, 200, { ok: true, entries })
    } catch (err) {
      sendJson(res, 500, {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      })
    }
    return true
  }

  if (req.method === 'POST' && path === '/projects') {
    const body = (await readJson(req)) as Partial<MetaProject>
    if (!body.id || !body.name) {
      sendJson(res, 400, { ok: false, message: 'id and name required' })
      return true
    }
    const project: MetaProject = {
      id: body.id,
      name: body.name,
      kind: parseProjectKind(body.kind),
      location: body.location ?? '',
      pinned: Boolean(body.pinned),
      archived: Boolean(body.archived),
      createdAt: body.createdAt ?? Date.now(),
    }
    upsertMetaProject(configDir, project)
    sendJson(res, 200, { ok: true, project })
    return true
  }

  if (req.method === 'POST' && path === '/projects/delete') {
    const body = (await readJson(req)) as { id?: string; deleteSessions?: boolean }
    if (!body.id) {
      sendJson(res, 400, { ok: false, message: 'id required' })
      return true
    }
    if (body.deleteSessions) {
      const doomed = listMetaSessions(configDir).filter((s) => s.projectId === body.id)
      for (const s of doomed) {
        deleteMetaSession(configDir, s.id)
        try {
          await deleteSessionFile(configDir, s.id)
        } catch {
          /* best-effort JSONL removal */
        }
      }
    }
    deleteMetaProject(configDir, body.id)
    sendJson(res, 200, { ok: true })
    return true
  }

  if (req.method === 'POST' && path === '/sessions/delete') {
    const body = (await readJson(req)) as { id?: string }
    if (!body.id) {
      sendJson(res, 400, { ok: false, message: 'id required' })
      return true
    }
    // Parallel children are a secondary record of this conversation: deleting
    // the parent must not leave hidden JSONL files nobody can reach again.
    for (const child of listChildMetaSessions(configDir, body.id)) {
      try {
        await feed.parallelRemove?.(child.id)
        await deleteSessionFile(configDir, child.id)
        deleteMetaSession(configDir, child.id)
      } catch {
        /* a missing/being-written child must not block deleting the parent */
      }
    }
    deleteMetaSession(configDir, body.id)
    try {
      await deleteSessionFile(configDir, body.id)
    } catch (err) {
      sendJson(res, 500, {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      })
      return true
    }
    sendJson(res, 200, { ok: true })
    return true
  }

  if (req.method === 'POST' && path === '/sessions/meta') {
    const body = (await readJson(req)) as {
      id?: string
      projectId?: string
      title?: string
      pinned?: boolean
      archived?: boolean
      avgTokPerSec?: number | null
    }
    if (!body.id) {
      sendJson(res, 400, { ok: false, message: 'id required' })
      return true
    }
    const next = patchMetaSession(configDir, body.id, {
      projectId: body.projectId,
      title: body.title,
      pinned: body.pinned,
      archived: body.archived,
      avgTokPerSec: body.avgTokPerSec,
    })
    if (!next) {
      sendJson(res, 404, { ok: false, message: `unknown session: ${body.id}` })
      return true
    }
    sendJson(res, 200, { ok: true, session: next })
    return true
  }

  if (req.method === 'POST' && path === '/meta/sync') {
    const count = await syncMetaSessionsFromJsonl(configDir)
    sendJson(res, 200, { ok: true, count, projects: listMetaProjects(configDir).length })
    return true
  }
  return false
}
