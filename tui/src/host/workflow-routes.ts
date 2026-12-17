/**
 * `/workflow/*`: the transport for the workflow module's panel data.
 *
 * The module owns the state (`templates` on disk, `runs` in memory); these routes
 * only expose the API it already declares through `api.modules.declare`. They
 * exist because the desktop is a separate process from the kernel — the browser
 * UI cannot read a Map inside the host.
 *
 * WHAT THIS IS NOT
 *
 * No graph editing happens here. A template is created/updated by the model's
 * `workflow::*` tools or by hand-editing its JSON file; the panel starts a stored
 * template and watches runs. That is the same split the web agent has (Canvas
 * writes templates, the run panel reads runs), minus the Canvas for now.
 *
 * WHEN THE MODULE IS OFF
 *
 * `api.modules.get('workflow')` is undefined and every route answers 503 rather
 * than pretending there are no runs. Disabling a module already cancels its live
 * runs, so "empty but fine" would hide the actual state.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { BodyTooLargeError, readJsonObject, sendJson } from './http-io.js'
import { applyFills } from '../plugins/workflow/fill-slots.js'
import type { WorkflowRuns } from '../plugins/workflow/runs.js'
import type { WorkflowTemplateStore } from '../plugins/workflow/templates.js'
import type { WorkflowPrompt, WorkflowResources } from '../plugins/workflow/types.js'
import { validateWorkflowPrompt } from '../plugins/workflow/validate.js'
import { isTemplateId } from '../plugins/workflow/templates.js'

/** The shape the plugin declares as its module api. */
export interface WorkflowModuleApi {
  templates: WorkflowTemplateStore
  runs: WorkflowRuns
}

export interface WorkflowRouteDeps {
  /** The module's api, or undefined when the module is off/absent. */
  api: () => WorkflowModuleApi | undefined
  /** Used when a run is started without an explicit `sessionId`. */
  currentSessionId: () => string | undefined
  /**
   * Is the module switched ON? The switch is the authority for WRITES: the api
   * object stays resolvable after a module is turned off, so "it answered" is
   * not "it is enabled" — a write accepted there would change files the user
   * just switched off.
   */
  enabled?: () => boolean
  /** Explicit loopback auth result; false refuses every workflow route. */
  loopback?: boolean
}

/** A graph is small JSON; anything past this is not a prompt. */
const MAX_BODY = 4 << 20

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function apiOr503(res: ServerResponse, deps: WorkflowRouteDeps): WorkflowModuleApi | undefined {
  const api = deps.api()
  if (!api) {
    sendJson(res, 503, {
      ok: false,
      message: 'workflow module is disabled; enable it in /modules to read runs',
    })
  }
  return api
}

/**
 * The same gate for a write, plus the module switch.
 *
 * `api()` resolves even with the module off (the capability stays registered),
 * so a write path that only asked for the api would edit templates for a module
 * the user has turned off.
 */
function writableOr503(
  res: ServerResponse,
  deps: WorkflowRouteDeps,
): WorkflowModuleApi | undefined {
  if (deps.enabled && !deps.enabled()) {
    sendJson(res, 503, {
      ok: false,
      message: 'workflow module is disabled; enable it in /modules to edit templates',
    })
    return undefined
  }
  return apiOr503(res, deps)
}

function fail(res: ServerResponse, err: unknown, status = 500): void {
  sendJson(res, status, {
    ok: false,
    message: err instanceof Error ? err.message : String(err),
  })
}

async function readBody(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<Record<string, unknown> | undefined> {
  try {
    const body = await readJsonObject(req, MAX_BODY)
    if (!body) sendJson(res, 400, { ok: false, message: 'body must be a JSON object' })
    return body
  } catch (err) {
    if (err instanceof BodyTooLargeError) {
      sendJson(res, 413, { ok: false, message: err.message })
      return undefined
    }
    throw err
  }
}

/** True when the request was a workflow route and has been answered. */
export async function handleWorkflowRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: WorkflowRouteDeps,
): Promise<boolean> {
  const path = url.pathname.replace(/\/+$/, '')
  if (!path.startsWith('/workflow')) return false
  if (deps.loopback === false) {
    sendJson(res, 403, { ok: false, message: 'loopback only' })
    return true
  }

  // ---- GET /workflow/templates ------------------------------------------
  if (path === '/workflow/templates' && req.method === 'GET') {
    const api = apiOr503(res, deps)
    if (!api) return true
    try {
      sendJson(res, 200, { ok: true, templates: await api.templates.list() })
    } catch (err) {
      fail(res, err)
    }
    return true
  }

  // ---- GET /workflow/runs?sessionId= ------------------------------------
  if (path === '/workflow/runs' && req.method === 'GET') {
    const api = apiOr503(res, deps)
    if (!api) return true
    const sessionId = (url.searchParams.get('sessionId') ?? '').trim()
    try {
      sendJson(res, 200, { ok: true, runs: api.runs.list(sessionId || undefined) })
    } catch (err) {
      fail(res, err)
    }
    return true
  }

  // ---- POST /workflow/templates { name, description?, prompt, resources? } --
  if (path === '/workflow/templates' && req.method === 'POST') {
    const api = writableOr503(res, deps)
    if (!api) return true
    const body = await readBody(req, res)
    if (!body) return true

    const name = typeof body.name === 'string' ? body.name.trim() : ''
    if (!name) {
      sendJson(res, 400, { ok: false, message: 'name required' })
      return true
    }
    if (!isPlainObject(body.prompt)) {
      sendJson(res, 400, { ok: false, message: 'prompt must be an object map of nodeId → node' })
      return true
    }
    // Same validation `/workflow run` does up front, so a saved template is not
    // a graph that can only fail later.
    const validated = validateWorkflowPrompt(body.prompt)
    if (!validated.ok) {
      sendJson(res, 400, {
        ok: false,
        message: validated.errors?.join('; ') ?? 'invalid prompt',
      })
      return true
    }
    try {
      const template = await api.templates.create({
        name,
        description: typeof body.description === 'string' ? body.description : '',
        prompt: body.prompt as unknown as WorkflowPrompt,
        ...(isPlainObject(body.resources)
          ? { resources: body.resources as WorkflowResources }
          : {}),
      })
      sendJson(res, 200, { ok: true, template })
    } catch (err) {
      fail(res, err, 400)
    }
    return true
  }

  // ---- POST /workflow/templates/update { id, name?, description?, prompt?, resources? }
  if (path === '/workflow/templates/update' && req.method === 'POST') {
    const api = writableOr503(res, deps)
    if (!api) return true
    const body = await readBody(req, res)
    if (!body) return true
    const id = typeof body.id === 'string' ? body.id.trim() : ''
    if (!isTemplateId(id)) {
      sendJson(res, 400, { ok: false, message: 'id must be [A-Za-z0-9_-]{1,64}' })
      return true
    }
    // A prompt that arrives is validated the same way create validates it: an
    // edit that stores a graph the runner would reject is a template that only
    // fails later, where the cause is gone.
    if (body.prompt !== undefined) {
      if (!isPlainObject(body.prompt)) {
        sendJson(res, 400, { ok: false, message: 'prompt must be an object map of nodeId → node' })
        return true
      }
      const validated = validateWorkflowPrompt(body.prompt)
      if (!validated.ok) {
        sendJson(res, 400, { ok: false, message: validated.errors?.join('; ') ?? 'invalid prompt' })
        return true
      }
    }
    try {
      const template = await api.templates.update(id, {
        ...(typeof body.name === 'string' ? { name: body.name } : {}),
        ...(typeof body.description === 'string' ? { description: body.description } : {}),
        ...(isPlainObject(body.prompt) ? { prompt: body.prompt as unknown as WorkflowPrompt } : {}),
        ...(isPlainObject(body.resources)
          ? { resources: body.resources as WorkflowResources }
          : {}),
      })
      if (!template) {
        sendJson(res, 404, { ok: false, message: `unknown workflow template: ${id}` })
        return true
      }
      sendJson(res, 200, { ok: true, template })
    } catch (err) {
      fail(res, err, 400)
    }
    return true
  }

  // ---- POST /workflow/templates/delete { id } ---------------------------
  if (path === '/workflow/templates/delete' && req.method === 'POST') {
    const api = writableOr503(res, deps)
    if (!api) return true
    const body = await readBody(req, res)
    if (!body) return true
    const id = typeof body.id === 'string' ? body.id.trim() : ''
    if (!isTemplateId(id)) {
      sendJson(res, 400, { ok: false, message: 'id must be [A-Za-z0-9_-]{1,64}' })
      return true
    }
    try {
      const result = await api.templates.delete(id)
      if (!result.deleted) {
        // A built-in that was never shadowed has no file: deleting it is not a
        // failure so much as a no-op, and the caller needs to know which.
        sendJson(res, result.builtin ? 409 : 404, {
          ok: false,
          message: result.builtin
            ? '内置模板不能删除；改动会以用户副本保存，删掉副本即恢复内置'
            : `unknown workflow template: ${id}`,
          builtin: result.builtin,
        })
        return true
      }
      sendJson(res, 200, { ok: true, deleted: true, restoredBuiltin: result.builtin })
    } catch (err) {
      fail(res, err, 400)
    }
    return true
  }

  // ---- POST /workflow/run { templateId | prompt, sessionId?, resources? } --
  if (path === '/workflow/run' && req.method === 'POST') {
    const api = apiOr503(res, deps)
    if (!api) return true
    const body = await readBody(req, res)
    if (!body) return true

    const requested = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
    const sessionId = requested || (deps.currentSessionId() ?? '').trim()
    if (!sessionId) {
      sendJson(res, 400, {
        ok: false,
        message: 'sessionId required: no current session and none supplied',
      })
      return true
    }

    const templateId = typeof body.templateId === 'string' ? body.templateId.trim() : ''
    let prompt: WorkflowPrompt
    let resources: WorkflowResources | undefined = isPlainObject(body.resources)
      ? (body.resources as WorkflowResources)
      : undefined

    if (templateId) {
      let template: Awaited<ReturnType<WorkflowTemplateStore['get']>>
      try {
        template = await api.templates.get(templateId)
      } catch (err) {
        fail(res, err)
        return true
      }
      if (!template) {
        sendJson(res, 404, { ok: false, message: `unknown workflow template: ${templateId}` })
        return true
      }
      // Trigger templates are started by their own mechanism (currently the
      // design tree's 「并行实现」). Accepting one here would run it without the
      // fills it requires.
      if (template.trigger) {
        sendJson(res, 409, {
          ok: false,
          message: `模板「${template.name}」只能由执行树的「并行实现」启动`,
        })
        return true
      }
      prompt = template.prompt
      // Merge, not replace: the client sending one override (`notify: 'none'`)
      // must not silently drop the template's timeout/concurrency. Body wins.
      resources = { ...(template.resources ?? {}), ...(resources ?? {}) }
    } else if (isPlainObject(body.prompt)) {
      prompt = body.prompt as unknown as WorkflowPrompt
    } else {
      sendJson(res, 400, { ok: false, message: 'templateId or prompt required' })
      return true
    }

    // `fills` is the same literal-input mechanism the model's `workflow::fill_run`
    // uses: the task panel fills `<nodeId>.<field>` (e.g. `1.text`) on a stored
    // template without rebuilding the graph in the browser.
    if (isPlainObject(body.fills)) {
      prompt = applyFills(prompt, body.fills as Record<string, unknown>)
    }

    try {
      // `start` validates the graph before recording anything, so a bad prompt
      // leaves no half-created run behind. Its throw is the caller's only chance
      // to see which links are wrong.
      const label = typeof body.label === 'string' ? body.label.trim() : ''
      const run = api.runs.start({
        sessionId,
        prompt,
        ...(templateId ? { templateId } : {}),
        ...(label ? { label } : {}),
        ...(resources ? { resources } : {}),
      })
      sendJson(res, 200, { ok: true, run })
    } catch (err) {
      fail(res, err, 400)
    }
    return true
  }

  // ---- POST /workflow/runs/cancel { runId } ------------------------------
  if (path === '/workflow/runs/cancel' && req.method === 'POST') {
    const api = apiOr503(res, deps)
    if (!api) return true
    const body = await readBody(req, res)
    if (!body) return true
    const runId = typeof body.runId === 'string' ? body.runId.trim() : ''
    if (!runId) {
      sendJson(res, 400, { ok: false, message: 'runId required' })
      return true
    }
    // False means there is nothing live to abort: finished, forgotten (runs are
    // in memory), or never existed. The run summary, when known, says which.
    if (!api.runs.cancel(runId)) {
      const known = api.runs.get(runId)
      sendJson(res, known ? 409 : 404, {
        ok: false,
        message: known ? `run is not live (${known.status})` : `unknown run: ${runId}`,
        ...(known ? { run: known } : {}),
      })
      return true
    }
    sendJson(res, 200, { ok: true, runId })
    return true
  }

  sendJson(res, 404, { ok: false, message: `not found: ${path}` })
  return true
}
