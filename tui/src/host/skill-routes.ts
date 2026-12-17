/**
 * Skill market routes for agent-desktop.
 *
 *   GET  /plugin-market/search?q=&sources=github,clawhub&limit=
 *   POST /plugin-market/resolve  { source, ref, version?, subdir? }
 *   POST /plugin-market/install  { source, ref, version?, subdir?, name?, description? }
 *
 * Loopback-only like the rest of the control plane, and the feed method is
 * optional: a feed without the market answers 503 instead of an empty list that
 * would read as "no such skill".
 */
import { type IncomingMessage, type ServerResponse } from 'node:http'

import { readJson, sendJson } from './http-io.js'
import type { HostDeps } from './host-deps.js'
import type { SkillSource } from '../plugin-hub/skill-book/types.js'

const SOURCES: readonly SkillSource[] = ['github', 'clawhub']

export async function handleSkillRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: HostDeps,
  opts: { loopback?: boolean } = {},
): Promise<boolean> {
  const feed = deps.session.feed
  const path = url.pathname.replace(/\/+$/, '') || '/'
  if (!path.startsWith('/plugin-market/')) return false
  if (opts.loopback === false) {
    sendJson(res, 403, { ok: false, message: 'loopback only' })
    return true
  }

  if (req.method === 'GET' && path === '/plugin-market/search') {
    if (!feed.pluginMarketSearch) {
      sendJson(res, 503, { ok: false, message: 'skill market unavailable in this host mode' })
      return true
    }
    const q = (url.searchParams.get('q') ?? '').trim()
    if (q.length < 2) {
      sendJson(res, 400, { ok: false, message: 'q must be at least 2 characters' })
      return true
    }
    const requested = (url.searchParams.get('sources') ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((s): s is SkillSource => (SOURCES as readonly string[]).includes(s))
    const limit = clampLimit(url.searchParams.get('limit'))
    try {
      const result = await feed.pluginMarketSearch({
        q,
        ...(requested.length > 0 ? { sources: requested } : {}),
        limit,
      })
      sendJson(res, 200, result)
    } catch (err) {
      sendJson(res, 502, { ok: false, message: errorText(err) })
    }
    return true
  }

  if (req.method === 'POST' && path === '/plugin-market/resolve') {
    if (!feed.pluginResolveSkill) {
      sendJson(res, 503, { ok: false, message: 'skill market unavailable in this host mode' })
      return true
    }
    const body = (await readJson(req)) as Record<string, unknown>
    const parsed = parseTarget(body)
    if ('error' in parsed) {
      sendJson(res, 400, { ok: false, message: parsed.error })
      return true
    }
    try {
      sendJson(res, 200, await feed.pluginResolveSkill(parsed.target))
    } catch (err) {
      sendJson(res, 502, { ok: false, message: errorText(err) })
    }
    return true
  }

  if (req.method === 'POST' && path === '/plugin-market/install') {
    if (!feed.pluginInstallSkill) {
      sendJson(res, 503, { ok: false, message: 'skill market unavailable in this host mode' })
      return true
    }
    const body = (await readJson(req)) as Record<string, unknown>
    const parsed = parseTarget(body)
    if ('error' in parsed) {
      sendJson(res, 400, { ok: false, message: parsed.error })
      return true
    }
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    const description = typeof body.description === 'string' ? body.description.trim() : ''
    try {
      sendJson(
        res,
        200,
        await feed.pluginInstallSkill({
          ...parsed.target,
          ...(name ? { name } : {}),
          ...(description ? { description } : {}),
        }),
      )
    } catch (err) {
      // A refused install is a normal answer (collision, no SKILL.md, suspicious
      // skill): 400 with the reason the UI shows verbatim.
      sendJson(res, 400, { ok: false, message: errorText(err) })
    }
    return true
  }

  return false
}

type Target =
  | { source: 'github'; ref: string; version?: string; subdir?: string }
  | { source: 'clawhub'; ref: string; version?: string }

function parseTarget(body: Record<string, unknown>): { target: Target } | { error: string } {
  const source = typeof body.source === 'string' ? body.source.trim().toLowerCase() : ''
  if (source !== 'github' && source !== 'clawhub') {
    return { error: 'source must be github or clawhub' }
  }
  const ref = typeof body.ref === 'string' ? body.ref.trim() : ''
  if (!ref) return { error: 'ref is required' }
  const version = typeof body.version === 'string' ? body.version.trim() : ''
  const subdir = typeof body.subdir === 'string' ? body.subdir.trim() : ''
  if (source === 'github') {
    return {
      target: {
        source,
        ref,
        ...(version ? { version } : {}),
        ...(subdir ? { subdir } : {}),
      },
    }
  }
  return { target: { source, ref, ...(version ? { version } : {}) } }
}

function clampLimit(raw: string | null): number {
  const n = Number(raw ?? '')
  if (!Number.isFinite(n) || n <= 0) return 10
  return Math.min(Math.max(1, Math.trunc(n)), 30)
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
