/**
 * HTTP routes for the built-in GitHub ecosystem discovery plugin.
 *
 *   GET    /github-discover/token[?probe=1]
 *   POST   /github-discover/token          { token }         (loopback-only)
 *   DELETE /github-discover/token                            (loopback-only)
 *   GET    /github-discover/search?q=&kind=&language=&limit=&code=&refresh=
 *   POST   /github-discover/inspect        { repo, subdir?, includeReadme? }
 *
 * Token mutations are strictly loopback-only so a LAN client (when
 * `WAW_TUI_HOST_BIND` is widened) can never replace or read credentials.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { readJson, sendJson } from './http-io.js'
import {
  GithubCredentialError,
  clearGithubToken,
  inspectGithubRepo,
  probeGithubToken,
  readGithubTokenState,
  saveGithubToken,
  searchGithubDiscover,
  type DiscoverKind,
} from '../github-discover/index.js'

const VALID_KINDS = new Set<DiscoverKind>(['all', 'skill', 'mcp', 'plugin', 'project'])

export interface GithubDiscoverRouteDeps {
  configDir: string
  loopback?: boolean
}

export async function handleGithubDiscoverRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: GithubDiscoverRouteDeps,
): Promise<boolean> {
  const path = url.pathname.replace(/\/+$/, '') || '/'
  if (!path.startsWith('/github-discover/')) return false

  if (req.method === 'GET' && path === '/github-discover/token') {
    const probe = url.searchParams.get('probe') === '1' || url.searchParams.get('probe') === 'true'
    try {
      const status = probe
        ? await probeGithubToken(deps.configDir)
        : await readGithubTokenState(deps.configDir)
      sendJson(res, 200, { ok: true, status })
    } catch (err) {
      sendJson(res, 500, { ok: false, message: errorText(err) })
    }
    return true
  }

  if (req.method === 'POST' && path === '/github-discover/token') {
    if (deps.loopback === false) {
      sendJson(res, 403, { ok: false, message: 'GitHub Token 仅允许从本机修改' })
      return true
    }
    const body = (await readJson(req)) as { token?: unknown }
    const token = typeof body.token === 'string' ? body.token : ''
    try {
      await saveGithubToken(deps.configDir, token)
      const status = await probeGithubToken(deps.configDir)
      sendJson(res, 200, { ok: true, status })
    } catch (err) {
      const code = err instanceof GithubCredentialError ? 400 : 500
      sendJson(res, code, { ok: false, message: errorText(err) })
    }
    return true
  }

  if (req.method === 'DELETE' && path === '/github-discover/token') {
    if (deps.loopback === false) {
      sendJson(res, 403, { ok: false, message: 'GitHub Token 仅允许从本机清除' })
      return true
    }
    try {
      await clearGithubToken(deps.configDir)
      const status = await readGithubTokenState(deps.configDir)
      sendJson(res, 200, { ok: true, status })
    } catch (err) {
      sendJson(res, 500, { ok: false, message: errorText(err) })
    }
    return true
  }

  if (req.method === 'GET' && path === '/github-discover/search') {
    const q = (url.searchParams.get('q') ?? '').trim()
    if (q.length < 1) {
      sendJson(res, 400, { ok: false, message: 'q is required' })
      return true
    }
    const rawKind = (url.searchParams.get('kind') ?? 'all').trim().toLowerCase() as DiscoverKind
    const kind: DiscoverKind = VALID_KINDS.has(rawKind) ? rawKind : 'all'
    const language = (url.searchParams.get('language') ?? '').trim() || undefined
    const limit = clampLimit(url.searchParams.get('limit'))
    const codeParam = url.searchParams.get('code')
    const includeCode =
      codeParam === '1' || codeParam === 'true'
        ? true
        : codeParam === '0' || codeParam === 'false'
          ? false
          : undefined
    const bypassCache =
      url.searchParams.get('refresh') === '1' || url.searchParams.get('refresh') === 'true'

    try {
      const result = await searchGithubDiscover({
        query: q,
        kind,
        language,
        limit,
        includeCode,
        bypassCache,
        configDir: deps.configDir,
      })
      sendJson(res, 200, { ok: true, result })
    } catch (err) {
      sendJson(res, 502, { ok: false, message: errorText(err) })
    }
    return true
  }

  if (req.method === 'POST' && path === '/github-discover/inspect') {
    const body = (await readJson(req)) as {
      repo?: unknown
      subdir?: unknown
      includeReadme?: unknown
    }
    const repo = typeof body.repo === 'string' ? body.repo.trim() : ''
    if (!repo) {
      sendJson(res, 400, { ok: false, message: 'repo is required' })
      return true
    }
    const subdir = typeof body.subdir === 'string' ? body.subdir.trim() : undefined
    const includeReadme = typeof body.includeReadme === 'boolean' ? body.includeReadme : true

    try {
      const detail = await inspectGithubRepo({
        repo,
        subdir,
        includeReadme,
        configDir: deps.configDir,
      })
      sendJson(res, 200, { ok: true, detail })
    } catch (err) {
      sendJson(res, 502, { ok: false, message: errorText(err) })
    }
    return true
  }

  return false
}

function clampLimit(raw: string | null): number {
  const n = Number(raw ?? '')
  if (!Number.isFinite(n) || n <= 0) return 15
  return Math.min(Math.max(1, Math.trunc(n)), 30)
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
