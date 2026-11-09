/**
 * The JSON/HTTP plumbing shared by the host's route modules.
 *
 * Extracted from `http-host.ts` so a route module (the remote control plane)
 * can be exercised in isolation without importing — and therefore starting — the
 * server. Behaviour is unchanged: CORS is uniform, a malformed body reads as
 * `{}`, and a body that exceeds its limit is refused while it is still streaming.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'

/**
 * Origins this host serves besides plain non-browser clients.
 *
 * The desktop webview reports `tauri://localhost` (Linux/macOS) or an
 * `http(s)://tauri.localhost` URL (Windows); Vite dev serves the UI from 5190
 * and proxies `/tui-host`, and a page that talks to 5191 directly is the same
 * machine. Anything else gets a 403 — a host with no auth must not be readable
 * by an arbitrary page that happens to reach loopback.
 */
const DEFAULT_ALLOWED_ORIGINS = [
  'tauri://localhost',
  'http://tauri.localhost',
  'https://tauri.localhost',
  'http://127.0.0.1:5190',
  'http://localhost:5190',
  'http://127.0.0.1:5191',
  'http://localhost:5191',
]

function allowedOrigins(): string[] {
  const extra = (process.env.WAW_TUI_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
  return [...DEFAULT_ALLOWED_ORIGINS, ...extra]
}

/**
 * A browser request carries `Origin`; a CLI/Node client does not.
 *
 * Loopback pages are allowed on any port: the dev server's port can move (and
 * the packaged app is reached through a proxy in browser mode), while a remote
 * site — or a DNS-rebinding hostname — still fails. A process that can serve a
 * page on this machine already has local access.
 */
export function isAllowedOrigin(origin: string | undefined): boolean {
  if (!origin) return true
  if (allowedOrigins().includes(origin)) return true
  try {
    const { hostname } = new URL(origin)
    return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]'
  } catch {
    return false
  }
}

/**
 * Reflect the caller's origin once per request. Route modules also call
 * `cors()`; it must not overwrite this with `*` (a wildcard would let the
 * browser hand the answer to the page whose origin we just refused).
 */
export function applyCors(req: IncomingMessage, res: ServerResponse): void {
  const origin = req.headers.origin
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Vary', 'Origin')
  } else {
    res.setHeader('Access-Control-Allow-Origin', '*')
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')
}

export function cors(res: ServerResponse): void {
  if (!res.getHeader('Access-Control-Allow-Origin')) {
    res.setHeader('Access-Control-Allow-Origin', '*')
  }
  if (!res.getHeader('Access-Control-Allow-Methods')) {
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS')
  }
  if (!res.getHeader('Access-Control-Allow-Headers')) {
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')
  }
}

/** The largest control body the host accepts; attachments use `readBody`. */
export const JSON_BODY_LIMIT = 1024 * 1024

export async function readJson(req: IncomingMessage, limit = JSON_BODY_LIMIT): Promise<unknown> {
  const raw = await readBody(req, limit)
  if (raw.length === 0) return {}
  try {
    return JSON.parse(raw.toString('utf8')) as unknown
  } catch {
    return {}
  }
}

/** The upload limit was hit before the body was fully read. */
export class BodyTooLargeError extends Error {
  constructor(readonly limit: number) {
    super(`body exceeds ${limit} bytes`)
    this.name = 'BodyTooLargeError'
  }
}

/**
 * Read a raw request body, refusing to buffer past `limit`.
 *
 * Checked while streaming, not just from Content-Length: a client that lies
 * about its length must not be able to make the host allocate unbounded memory.
 */
export async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const declared = Number(req.headers['content-length'] ?? '')
  if (Number.isFinite(declared) && declared > limit) throw new BodyTooLargeError(limit)
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.from(chunk)
    total += buf.length
    if (total > limit) throw new BodyTooLargeError(limit)
    chunks.push(buf)
  }
  return Buffer.concat(chunks)
}

/** A bounded JSON body: `undefined` when the bytes are not a JSON object. */
export async function readJsonObject(
  req: IncomingMessage,
  limit: number,
): Promise<Record<string, unknown> | undefined> {
  const raw = await readBody(req, limit)
  if (raw.length === 0) return {}
  try {
    const parsed = JSON.parse(raw.toString('utf8')) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}

export function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  extra?: Record<string, string>,
): void {
  cors(res)
  const raw = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(raw),
    ...extra,
  })
  res.end(raw)
}
