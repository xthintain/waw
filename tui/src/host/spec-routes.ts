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
import { BodyTooLargeError, readJsonObject, sendJson } from './http-io.js'
import type { SpecModuleApi } from '../plugins/spec/index.js'
import type {
  SpecContractInput,
  SpecCreateInput,
  SpecReadInput,
  SpecTaskToggleInput,
  SpecWriteInput,
} from '../plugins/spec/service.js'

/** An artifact section is a document; past this it is not one. */
const MAX_BODY = 1 << 20

export interface SpecRouteDeps {
  /** The module's api, or undefined when the module is off/absent. */
  api: () => SpecModuleApi | undefined
  /**
   * Is the module switched ON? Writes consult it: `api()` keeps resolving after
   * the module is turned off, and editing spec files for a module the user just
   * disabled is not something a switch should allow.
   */
  enabled?: () => boolean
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
  if (req.method !== 'GET' && req.method !== 'POST') {
    fail(res, 'method not allowed', 405)
    return true
  }
  if (!deps.loopback) {
    fail(res, 'the spec files are read and written from this machine only', 403)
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
  if (req.method === 'POST' && deps.enabled && !deps.enabled()) {
    fail(res, 'spec module is disabled; enable it in /modules to edit specs', 503)
    return true
  }

  // Writes must name their conversation: the default root is where the program
  // happens to run, and a spec section written there is a file the user did not
  // ask for. A remote-bound conversation has no local root to write (`rootFor`
  // answers with an error), so the model's remote spec tools remain the only
  // path for those — this route is the desktop's local editor.
  if (req.method === 'POST') return handleSpecWrites(req, res, path, api, deps)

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

/**
 * The write half: four POSTs, each a thin delegation to the module's service.
 *
 * Nothing here composes markdown or parses sections — the service owns that, and
 * a second implementation in the transport is how the desktop and the model come
 * to produce different files from the same request.
 */
async function handleSpecWrites(
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  api: SpecModuleApi,
  deps: SpecRouteDeps,
): Promise<boolean> {
  let body: Record<string, unknown>
  try {
    const parsed = await readJsonObject(req, MAX_BODY)
    if (!parsed) {
      fail(res, 'body must be a JSON object')
      return true
    }
    body = parsed
  } catch (err) {
    if (err instanceof BodyTooLargeError) {
      fail(res, err.message, 413)
      return true
    }
    throw err
  }

  const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
  if (!sessionId) {
    fail(res, 'sessionId required: a spec write must name its conversation')
    return true
  }
  const where = deps.rootFor(sessionId)
  if ('error' in where) {
    fail(res, where.error, 400)
    return true
  }
  const service = api.forRoot(where.root)
  const feature = typeof body.feature === 'string' ? body.feature : undefined
  const str = (key: string): string | undefined =>
    typeof body[key] === 'string' ? (body[key] as string) : undefined

  // ---- POST /spec/create { name, description?, stage? } -------------------
  if (path === '/spec/create') {
    const name = (str('name') ?? '').trim()
    if (!name) {
      fail(res, 'name required')
      return true
    }
    const input: SpecCreateInput = { name }
    const description = str('description')
    const stage = str('stage')
    if (description !== undefined) input.description = description
    if (stage !== undefined) input.stage = stage
    const result = await service.create(input)
    sendJson(res, result.ok ? 200 : 400, result)
    return true
  }

  // ---- POST /spec/write { feature?, artifact?, section?, content, mode?, stage? }
  if (path === '/spec/write') {
    const content = str('content')
    if (typeof content !== 'string') {
      fail(res, 'content required')
      return true
    }
    // A mode outside the enum would be silently defaulted by the service and the
    // caller would never learn its request was not understood.
    const mode = str('mode')
    if (mode !== undefined && mode !== 'replace' && mode !== 'append' && mode !== 'overwrite') {
      fail(res, 'mode must be replace|append|overwrite')
      return true
    }
    const input: SpecWriteInput = { content }
    if (feature !== undefined) input.feature = feature
    const artifact = str('artifact')
    const section = str('section')
    const stage = str('stage')
    if (artifact !== undefined) input.artifact = artifact
    if (section !== undefined) input.section = section
    if (stage !== undefined) input.stage = stage
    if (mode !== undefined) input.mode = mode
    const result = await service.write(input)
    sendJson(res, result.ok ? 200 : 400, result)
    return true
  }

  // ---- POST /spec/contract { feature?, file, content, mode? } -------------
  if (path === '/spec/contract') {
    const file = (str('file') ?? '').trim()
    const content = str('content')
    if (!file) {
      fail(res, 'file required (e.g. http-api.md)')
      return true
    }
    if (typeof content !== 'string') {
      fail(res, 'content required')
      return true
    }
    const mode = str('mode')
    if (mode !== undefined && mode !== 'append' && mode !== 'overwrite') {
      fail(res, 'mode must be append|overwrite')
      return true
    }
    const input: SpecContractInput = { file, content }
    if (feature !== undefined) input.feature = feature
    if (mode !== undefined) input.mode = mode
    const result = await service.writeContract(input)
    sendJson(res, result.ok ? 200 : 400, result)
    return true
  }

  // ---- POST /spec/task { feature?, taskId, done? } -----------------------
  if (path === '/spec/task') {
    const taskId = (str('taskId') ?? '').trim()
    if (!taskId) {
      fail(res, 'taskId required (e.g. T012)')
      return true
    }
    const input: SpecTaskToggleInput = { taskId }
    if (feature !== undefined) input.feature = feature
    if (typeof body.done === 'boolean') input.done = body.done
    const result = await service.toggleTask(input)
    sendJson(res, result.ok ? 200 : 400, result)
    return true
  }

  fail(res, `not found: ${path}`, 404)
  return true
}
