/**
 * `/spec/*`: the desktop panel's read-only view of the spec index.
 *
 * The index belongs to the bundled `spec` module (declared with `api: service`),
 * so these routes reach it through `feed.moduleApi('spec')` and answer 503 when
 * the module is off — the same rule the scheduler routes follow. Reading is
 * deliberately separated from writing: the panel shows the map and one section,
 * and every mutation stays with the model's per-capability `spec::*` tools or the
 * user's editor.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { sendJson } from './http-io.js'
import type { SpecModuleApi } from '../plugins/spec/index.js'
import type { SpecReadInput } from '../plugins/spec/service.js'

export interface SpecRouteDeps {
  /** The module's api, or undefined when the module is off/absent. */
  api: () => SpecModuleApi | undefined
  /**
   * The LOCAL root of the conversation the panel is showing. A remote binding
   * cannot be read from this machine, so it answers with a reason rather than
   * listing the host's own checkout.
   */
  rootFor: (sessionId?: string) => { root: string } | { error: string }
  loopback: boolean
}

function fail(res: ServerResponse, message: string, status = 400): void {
  sendJson(res, status, { ok: false, message })
}

function str(url: URL, key: string): string | undefined {
  const value = url.searchParams.get(key)
  return value === null ? undefined : value
}

function number(url: URL, key: string): number | undefined {
  const raw = url.searchParams.get(key)
  if (raw === null || raw.trim() === '') return undefined
  const n = Number(raw)
  return Number.isFinite(n) ? n : undefined
}

/** True when the request was a spec route and has been answered. */
export async function handleSpecRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: SpecRouteDeps,
): Promise<boolean> {
  const path = url.pathname.replace(/\/+$/, '')
  if (!path.startsWith('/spec')) return false
  if (req.method !== 'GET') {
    fail(res, 'method not allowed', 405)
    return true
  }
  if (!deps.loopback) {
    fail(res, 'the spec index is read from this machine only', 403)
    return true
  }
  const api = deps.api()
  if (!api) {
    sendJson(res, 503, {
      ok: false,
      message: 'spec module is disabled; enable it in /modules to read the spec index',
    })
    return true
  }

  const where = deps.rootFor(str(url, 'sessionId'))
  if ('error' in where) {
    fail(res, where.error, 400)
    return true
  }
  const service = api.forRoot(where.root)

  // ---- GET /spec/index?feature= -----------------------------------------
  if (path === '/spec/index') {
    const result = await service.index(str(url, 'feature'))
    if (!result.ok) {
      fail(res, result.error, 404)
      return true
    }
    sendJson(res, 200, { ok: true, index: result.index })
    return true
  }

  // ---- GET /spec/read?feature=&artifact=&section=&offset=&maxChars= ------
  if (path === '/spec/read') {
    const input: SpecReadInput = {}
    const feature = str(url, 'feature')
    const artifact = str(url, 'artifact')
    const file = str(url, 'file')
    const section = str(url, 'section')
    const offset = number(url, 'offset')
    const maxChars = number(url, 'maxChars')
    if (feature) input.feature = feature
    if (artifact) input.artifact = artifact
    if (file) input.file = file
    if (section) input.section = section
    if (offset !== undefined) input.offset = offset
    if (maxChars !== undefined) input.maxChars = maxChars
    const result = await service.read(input)
    if (!result.ok) {
      fail(res, result.error, 404)
      return true
    }
    sendJson(res, 200, result)
    return true
  }

  fail(res, `not found: ${path}`, 404)
  return true
}
