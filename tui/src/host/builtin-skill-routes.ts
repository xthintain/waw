/**
 * `/skills/builtin`: the shipped skill books, editable from Settings.
 *
 *   GET  /skills/builtin                 { skills: BuiltinSkillRow[] }
 *   GET  /skills/builtin/:id             { skill: BuiltinSkillDetail }   — both texts, untruncated
 *   POST /skills/builtin/:id             { text }                       — save; "" restores
 *   POST /skills/builtin/:id/restore                                    — drop the override
 *   POST /skills/builtin/polish          { id?, text }                  — rewrite the body only
 *
 * A book is model-facing instructions, and these routes write it, so all of them
 * are loopback-only — including the reads, whose payload is the full document
 * rather than the existing `/plugins` row. The edit itself lands in
 * `.edited/SKILL.md` (never the shipped file), which is what makes "restore"
 * exact and a program upgrade non-destructive.
 *
 * Polishing sends the book's BODY to the configured provider. That is the only
 * outbound copy, it happens only when the button is pressed, and a missing key
 * is a refusal (409) — nothing is rewritten locally to fake a polish.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'

import {
  polishSkillBook,
  MAX_SKILL_INPUT_CHARS,
  type PolishProvider,
} from '../agent/skill-book-polish.js'
import { SkillEditTooLarge } from '../plugin-hub/skill-book/index.js'
import type { BuiltinSkillDetail, BuiltinSkillRow } from '../feed/types.js'
import { BodyTooLargeError, readJsonObject, sendJson } from './http-io.js'

/** A whole `SKILL.md` travels in one JSON string; escaped, 512 KiB is generous. */
const MAX_BODY = 512 * 1024

/** A book is longer than a note, so polishing gets more room than `/tool-guidance`. */
const POLISH_TIMEOUT_MS = 60_000

const PREFIX = '/skills/builtin'

export interface BuiltinSkillRouteDeps {
  /** Both reads and writes: the payload is the whole book. */
  loopback: boolean
  list: () => BuiltinSkillRow[]
  read: (id: string) => BuiltinSkillDetail | null
  /** Empty text restores the shipped book. Serialised per id by the feed. */
  save: (id: string, text: string) => Promise<BuiltinSkillDetail | null>
  /** The default model, or why there is none. Read per call: models change. */
  provider: () => { ok: true; provider: PolishProvider } | { ok: false; reason: string }
  timeoutMs?: number
}

export async function handleBuiltinSkillRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: BuiltinSkillRouteDeps,
): Promise<boolean> {
  const path = url.pathname.replace(/\/+$/, '')
  if (path !== PREFIX && !path.startsWith(`${PREFIX}/`)) return false

  if (!deps.loopback) {
    sendJson(res, 403, { ok: false, message: 'builtin skills are local-only' })
    return true
  }

  if (req.method === 'GET') {
    if (path === PREFIX) {
      sendJson(res, 200, { ok: true, skills: deps.list() })
      return true
    }
    const id = idFrom(path, '')
    if (!id) return badPath(res, path)
    const skill = deps.read(id)
    if (!skill) return unknown(res, id)
    sendJson(res, 200, { ok: true, skill })
    return true
  }

  if (req.method !== 'POST') return false

  if (path === `${PREFIX}/polish`) return await polish(req, res, deps)

  const restore = path.endsWith('/restore')
  const id = idFrom(path, restore ? '/restore' : '')
  if (!id) return badPath(res, path)

  let body: Record<string, unknown> | undefined
  if (!restore) {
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
    if (typeof body.text !== 'string') {
      sendJson(res, 400, { ok: false, code: 'bad_text', message: 'text must be a string' })
      return true
    }
  }

  // Writing a book we did not list would mean writing beside a directory we
  // have not read; the read is the existence check.
  if (!deps.read(id)) return unknown(res, id)

  const text = restore ? '' : (body!.text as string)
  try {
    const skill = await deps.save(id, text)
    if (!skill) return unknown(res, id)
    sendJson(res, 200, { ok: true, skill })
  } catch (err) {
    if (err instanceof SkillEditTooLarge) {
      sendJson(res, 413, { ok: false, code: 'too_large', message: err.message })
      return true
    }
    sendJson(res, 500, {
      ok: false,
      code: 'write_failed',
      message: `保存失败：${errText(err)}`,
    })
  }
  return true
}

async function polish(
  req: IncomingMessage,
  res: ServerResponse,
  deps: BuiltinSkillRouteDeps,
): Promise<boolean> {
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

  const id = typeof body.id === 'string' ? body.id.trim() : ''
  const text = typeof body.text === 'string' ? body.text : ''
  if (!text.trim()) {
    sendJson(res, 400, { ok: false, code: 'bad_text', message: 'text required' })
    return true
  }
  if (text.length > MAX_SKILL_INPUT_CHARS * 2) {
    // The whole document (frontmatter + body); the body ceiling is enforced by
    // the polisher, this only stops a huge paste before it reaches a provider.
    sendJson(res, 413, {
      ok: false,
      code: 'too_long_for_polish',
      message: `草稿最多 ${MAX_SKILL_INPUT_CHARS * 2} 字符`,
    })
    return true
  }

  const book = id ? deps.read(id) : null
  if (id && !book) return unknown(res, id)

  const picked = deps.provider()
  if (!picked.ok) {
    sendJson(res, 409, { ok: false, code: 'no_api_key', message: picked.reason })
    return true
  }

  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, deps.timeoutMs ?? POLISH_TIMEOUT_MS)
  const onClose = () => {
    if (!res.writableEnded) controller.abort()
  }
  res.on('close', onClose)

  try {
    const result = await polishSkillBook(
      picked.provider,
      {
        id: id || 'skill',
        name: book?.name ?? (id || 'skill'),
        ...(book?.description ? { description: book.description } : {}),
        text,
      },
      controller.signal,
    )
    if (res.writableEnded) return true
    sendJson(res, 200, { ok: true, ...(id ? { id } : {}), ...result })
  } catch (err) {
    if (res.writableEnded) return true
    if (timedOut) {
      sendJson(res, 504, { ok: false, code: 'timeout', message: '润色超时，请重试' })
    } else if (controller.signal.aborted) {
      sendJson(res, 499, { ok: false, code: 'aborted', message: '润色已取消' })
    } else if (errText(err).includes('过长')) {
      sendJson(res, 413, { ok: false, code: 'too_long_for_polish', message: errText(err) })
    } else if (errText(err).includes('正文为空')) {
      sendJson(res, 400, { ok: false, code: 'bad_text', message: errText(err) })
    } else {
      sendJson(res, 502, { ok: false, code: 'provider_failed', message: errText(err) })
    }
  } finally {
    clearTimeout(timer)
    res.off('close', onClose)
  }
  return true
}

/** `/skills/builtin/<id>[...]` → the decoded id, or ''. */
function idFrom(path: string, suffix: string): string {
  const rest = path.slice(PREFIX.length)
  if (!rest.startsWith('/')) return ''
  let id = rest.slice(1)
  if (suffix) {
    if (!id.endsWith(suffix)) return ''
    id = id.slice(0, -suffix.length)
  }
  if (!id || id.includes('/')) return ''
  try {
    return decodeURIComponent(id)
  } catch {
    return ''
  }
}

function unknown(res: ServerResponse, id: string): true {
  sendJson(res, 404, {
    ok: false,
    code: 'unknown_skill',
    message: `不是内置 skill：${id}`,
  })
  return true
}

function badPath(res: ServerResponse, path: string): true {
  sendJson(res, 400, { ok: false, code: 'bad_path', message: `无法识别的路径：${path}` })
  return true
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
