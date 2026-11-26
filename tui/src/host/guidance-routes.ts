/**
 * `/tool-guidance`: the user's words for a built-in tool's "when to use me".
 *
 *   POST /tool-guidance          { name, usage }   — save, or clear with ""
 *   POST /tool-guidance/polish   { name?, text }   — rewrite the draft
 *
 * Both are writes to model-facing text, so both are loopback-only and both
 * refuse a name that is not a built-in tool row in `GET /tools`: an MCP server
 * may take the same name later, and an edit that silently attached itself to a
 * stranger's tool would be worse than a refusal. The saved note reaches the
 * provider on the NEXT run (definitions serialize at run start) — the response
 * says what is stored, not what the current turn already advertised.
 *
 * Polishing sends the draft to the configured provider. That is the only
 * outbound copy, it happens only when the user presses the button, and no key
 * means a refusal — the endpoint is not rewritten locally to fake a polish.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'

import {
  MAX_GUIDANCE_CHARS,
  polishGuidance,
  type PolishProvider,
} from '../agent/tool-guidance-polish.js'
import { saveGuidanceOverride } from '../agent/tool-guidance-store.js'
import type { ToolEntry } from '../input/toolIndex.js'
import { BodyTooLargeError, readJsonObject, sendJson } from './http-io.js'

/** Both bodies are one note; 64 KiB is generous and still bounded. */
const MAX_BODY = 1 << 16

/** Slightly longer than a typical answer, short enough that a hung endpoint fails visibly. */
const POLISH_TIMEOUT_MS = 25_000

export interface GuidanceRouteDeps {
  configDir: string
  /** Writing model-facing text is a local action. */
  loopback: boolean
  /** `GET /tools`' rows — the same source the settings panel audits. */
  inventory: () => ToolEntry[]
  /**
   * The default model, or why there is none. A function so the route reads the
   * config at call time (the user may have just changed models).
   */
  provider: () => { ok: true; provider: PolishProvider } | { ok: false; reason: string }
  /** Override for tests; production uses `POLISH_TIMEOUT_MS`. */
  timeoutMs?: number
}

export async function handleGuidanceRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: GuidanceRouteDeps,
): Promise<boolean> {
  const path = url.pathname.replace(/\/+$/, '')
  if (path !== '/tool-guidance' && path !== '/tool-guidance/polish') return false
  if (req.method !== 'POST') return false

  if (!deps.loopback) {
    sendJson(res, 403, { ok: false, message: 'tool guidance is local-only' })
    return true
  }

  let body: Record<string, unknown> | undefined
  try {
    body = await readJsonObject(req, MAX_BODY)
  } catch (err) {
    if (err instanceof BodyTooLargeError) {
      sendJson(res, 413, { ok: false, code: 'too_large', message: err.message })
      return true
    }
    throw err
  }
  if (!body) {
    sendJson(res, 400, { ok: false, code: 'bad_body', message: 'body must be a JSON object' })
    return true
  }

  const name = typeof body.name === 'string' ? body.name.trim() : ''
  const row = name ? builtinRow(deps.inventory(), name) : undefined
  if (name && !row) {
    sendJson(res, 400, {
      ok: false,
      code: 'unknown_tool',
      message: `不是可编辑的内置工具：${name}`,
    })
    return true
  }

  if (path === '/tool-guidance') {
    if (typeof body.usage !== 'string') {
      sendJson(res, 400, { ok: false, code: 'bad_usage', message: 'usage must be a string' })
      return true
    }
    if (!row) {
      sendJson(res, 400, { ok: false, code: 'unknown_tool', message: 'name required' })
      return true
    }
    const usage = body.usage.trim()
    if (usage.length > MAX_GUIDANCE_CHARS) {
      sendJson(res, 400, {
        ok: false,
        code: 'too_long',
        message: `指导最多 ${MAX_GUIDANCE_CHARS} 字符`,
      })
      return true
    }
    try {
      await saveGuidanceOverride(deps.configDir, name, usage)
    } catch (err) {
      sendJson(res, 500, {
        ok: false,
        code: 'write_failed',
        message: `写入失败（本次进程内仍生效，重启会丢）：${errText(err)}`,
      })
      return true
    }
    // Re-read the inventory: the saved row is the answer, computed from the same
    // store `GET /tools` will serve.
    const saved = builtinRow(deps.inventory(), name)
    sendJson(res, 200, {
      ok: true,
      name,
      usage: saved?.usage ?? '',
      overridden: saved?.overridden === true,
      ...(saved?.overridden ? { usageDefault: saved.usageDefault ?? '' } : {}),
    })
    return true
  }

  // ---- polish ------------------------------------------------------------
  const text = typeof body.text === 'string' ? body.text.trim() : ''
  if (!text) {
    sendJson(res, 400, { ok: false, code: 'bad_text', message: 'text required' })
    return true
  }
  if (text.length > MAX_GUIDANCE_CHARS) {
    sendJson(res, 400, {
      ok: false,
      code: 'too_long',
      message: `草稿最多 ${MAX_GUIDANCE_CHARS} 字符`,
    })
    return true
  }

  const picked = deps.provider()
  if (!picked.ok) {
    // 409, not 200-with-the-input: pretending to polish would hide a config gap.
    sendJson(res, 409, { ok: false, code: 'no_api_key', message: picked.reason })
    return true
  }

  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, deps.timeoutMs ?? POLISH_TIMEOUT_MS)
  // A panel that goes away mid-polish must not leave the request running.
  const onClose = () => {
    if (!res.writableEnded) controller.abort()
  }
  res.on('close', onClose)

  try {
    const result = await polishGuidance(
      picked.provider,
      { name, description: row?.desc, text },
      controller.signal,
    )
    if (res.writableEnded) return true
    sendJson(res, 200, { ok: true, ...(name ? { name } : {}), ...result })
  } catch (err) {
    if (res.writableEnded) return true
    if (timedOut) {
      sendJson(res, 504, { ok: false, code: 'timeout', message: '润色超时，请重试' })
    } else if (controller.signal.aborted) {
      sendJson(res, 499, { ok: false, code: 'aborted', message: '润色已取消' })
    } else {
      sendJson(res, 502, {
        ok: false,
        code: 'provider_failed',
        message: errText(err),
      })
    }
  } finally {
    clearTimeout(timer)
    res.off('close', onClose)
  }
  return true
}

/** The rows the panel lets you edit: built-in tools, not MCP/skill servers. */
function builtinRow(rows: readonly ToolEntry[], name: string): ToolEntry | undefined {
  return rows.find(
    (row) => row.name === name && row.kind === 'tool' && (!row.source || row.source === 'builtin'),
  )
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
