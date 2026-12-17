/**
 * The JSON/HTTP plumbing shared by the host's route modules.
 *
 * Extracted from `http-host.ts` so a route module (the remote control plane)
 * can be exercised in isolation without importing — and therefore starting — the
 * server. Behaviour is unchanged: CORS is uniform, a malformed body reads as
 * `{}`, and a body that exceeds its limit is refused while it is still streaming.
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'

/**
 * Origins this host serves besides plain non-browser clients.
 *
 * The desktop webview reports `tauri://localhost` (Linux/macOS) or an
 * `http(s)://tauri.localhost` URL (Windows); Vite dev serves the UI from 5190
 * and proxies `/tui-host`. A page that talks to the host directly must be the
 * host's OWN origin (its configured port), not an arbitrary localhost port:
 * any local server could otherwise read the control plane. Anything else gets a
 * 403 — a host with no auth must not be readable by an arbitrary page that
 * happens to reach loopback.
 */
const TAURI_ORIGINS = ['tauri://localhost', 'http://tauri.localhost', 'https://tauri.localhost']
const DESKTOP_DEV_ORIGINS = ['http://127.0.0.1:5190', 'http://localhost:5190']

function normalizedOrigin(origin: string): string {
  return origin.trim().replace(/\/+$/, '')
}

export interface HostGateOptions {
  /** The address the host is bound to (`WAW_TUI_HOST_BIND`). */
  bind?: string
  /** The port the host listens on (`WAW_TUI_HOST_PORT`, default 5191). */
  port?: number
}

function hostPort(opts: HostGateOptions = {}): number {
  if (typeof opts.port === 'number' && Number.isFinite(opts.port) && opts.port > 0) return opts.port
  const fromEnv = Number(process.env.WAW_TUI_HOST_PORT || '')
  return Number.isFinite(fromEnv) && fromEnv > 0 ? fromEnv : 5191
}

function allowedOrigins(opts: HostGateOptions = {}): string[] {
  const port = hostPort(opts)
  const extra = [
    process.env.WAW_ALLOWED_ORIGINS ?? '',
    // Legacy name kept so existing developer setups keep working.
    process.env.WAW_TUI_ALLOWED_ORIGINS ?? '',
  ]
    .join(',')
    .split(',')
    .map(normalizedOrigin)
    .filter(Boolean)
  return [
    ...TAURI_ORIGINS,
    ...DESKTOP_DEV_ORIGINS,
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}`,
    ...extra,
  ]
}

/** ASCII control characters (including NUL and newlines) or DEL. */
export function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

/**
 * Parse a `Host` header. Returns null for anything that is not a plain
 * `host[:port]` (userinfo, path, whitespace, control characters, bad port).
 */
export function parseHostHeader(hostHeader: string | undefined): {
  hostname: string
  port?: number
} | null {
  if (typeof hostHeader !== 'string') return null
  const value = hostHeader.trim()
  if (!value || value !== hostHeader) return null
  if (hasControlCharacters(value) || /[\s/@?#\\]/.test(value)) return null
  let hostname: string
  let portRaw: string | undefined
  if (value.startsWith('[')) {
    const match = /^\[([0-9A-Fa-f:.]+)\](?::(\d{1,5}))?$/.exec(value)
    if (!match) return null
    hostname = match[1]!.toLowerCase()
    portRaw = match[2]
  } else {
    const match = /^([A-Za-z0-9.-]+)(?::(\d{1,5}))?$/.exec(value)
    if (!match) return null
    hostname = match[1]!.toLowerCase()
    portRaw = match[2]
  }
  if (portRaw !== undefined) {
    const port = Number(portRaw)
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null
    return { hostname, port }
  }
  return { hostname }
}

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '::1'])

function normalizeBindHost(bind: string): string {
  const trimmed = bind.trim().toLowerCase()
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) return trimmed.slice(1, -1)
  return trimmed
}

/**
 * Whether a `Host` header names this host.
 *
 * Only loopback names and (when the operator explicitly configured a
 * non-loopback `WAW_TUI_HOST_BIND`) that exact bind address are accepted. A
 * DNS-rebinding page reaches the socket with `Host: attacker.example`, which
 * fails here even though its peer address is loopback.
 */
export function isAllowedHost(hostHeader: string | undefined, opts: HostGateOptions = {}): boolean {
  const parsed = parseHostHeader(hostHeader)
  if (!parsed) return false
  if (LOOPBACK_HOSTNAMES.has(parsed.hostname)) return true
  const bind = normalizeBindHost(opts.bind ?? process.env.WAW_TUI_HOST_BIND ?? '')
  return Boolean(bind) && parsed.hostname === bind
}

/**
 * A browser request carries `Origin`; a CLI/Node client does not.
 *
 * Only exact, known origins are admitted: the Tauri webviews, the Vite dev
 * server on 5190, this host's own origin, and explicit `WAW_ALLOWED_ORIGINS`.
 * Loopback pages on arbitrary ports are NOT trusted.
 */
export function isAllowedOrigin(origin: string | undefined, opts: HostGateOptions = {}): boolean {
  if (!origin) return true
  return allowedOrigins(opts).includes(normalizedOrigin(origin))
}

/**
 * Whether a request carries a browser `Origin` that is explicitly on the
 * whitelist (as opposed to an absent `Origin`, which non-browser clients send).
 */
export function isExplicitAllowedOrigin(
  origin: string | undefined,
  opts: HostGateOptions = {},
): boolean {
  if (!origin) return false
  return allowedOrigins(opts).includes(normalizedOrigin(origin))
}

/**
 * `Sec-Fetch-Site: cross-site` marks a browser request from another site.
 *
 * Packaged Tauri webviews (`http://tauri.localhost`, `https://tauri.localhost`,
 * `tauri://localhost`) and `http://localhost:5190` are cross-site relative to
 * `http://127.0.0.1:5191` by the Fetch Metadata spec. Admit a cross-site
 * request ONLY when it carries an explicitly whitelisted `Origin` header
 * (page scripts cannot forge `Origin`). Cross-site requests without `Origin`
 * (e.g. `no-cors` / `<img>` / navigation) or with any foreign origin are still
 * refused.
 */
export function isCrossSiteRequest(req: IncomingMessage, opts: HostGateOptions = {}): boolean {
  const raw = req.headers['sec-fetch-site']
  const value = Array.isArray(raw) ? raw[0] : raw
  if (typeof value !== 'string' || value.trim().toLowerCase() !== 'cross-site') return false
  const originHeader = req.headers.origin
  const origin = Array.isArray(originHeader) ? originHeader[0] : originHeader
  return !isExplicitAllowedOrigin(origin, opts)
}

/** A socket peer on this machine: the only peer admitted without a token. */
export function isLoopbackAddress(address: string | undefined): boolean {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

export function isLoopbackRequest(req: IncomingMessage): boolean {
  return isLoopbackAddress(req.socket.remoteAddress)
}

/** Whether the configured bind address is reachable from beyond loopback. */
export function isNonLoopbackBind(bind = process.env.WAW_TUI_HOST_BIND ?? ''): boolean {
  const normalized = normalizeBindHost(bind)
  return Boolean(normalized) && !LOOPBACK_HOSTNAMES.has(normalized)
}

export function configuredHostToken(env: NodeJS.ProcessEnv = process.env): string {
  return (env.WAW_HOST_TOKEN ?? '').trim()
}

/** Constant-time token comparison; hashing equalises any length difference. */
export function hostTokenEquals(a: string, b: string): boolean {
  const digestA = createHash('sha256').update(a, 'utf8').digest()
  const digestB = createHash('sha256').update(b, 'utf8').digest()
  return timingSafeEqual(digestA, digestB)
}

function requestHostToken(req: IncomingMessage, url: URL): string | undefined {
  const authorization = req.headers.authorization
  if (typeof authorization === 'string') {
    const match = /^Bearer\s+(.+)$/i.exec(authorization.trim())
    if (match?.[1]?.trim()) return match[1].trim()
  }
  const headerToken = req.headers['x-waw-token']
  const rawHeader = Array.isArray(headerToken) ? headerToken[0] : headerToken
  if (typeof rawHeader === 'string' && rawHeader.trim()) return rawHeader.trim()
  // A browser EventSource cannot set headers, so `/events` alone may carry the
  // token as a query parameter.
  if ((url.pathname.replace(/\/+$/, '') || '/') === '/events') {
    const queryToken = url.searchParams.get('token')
    if (queryToken?.trim()) return queryToken.trim()
  }
  return undefined
}

/**
 * Token gate for every non-`/health` request. When no token is configured the
 * gate is open (the Host/Origin/loopback checks still apply).
 */
export function isHostTokenAuthorized(
  req: IncomingMessage,
  url: URL,
  token = configuredHostToken(),
): boolean {
  if (!token) return true
  const supplied = requestHostToken(req, url)
  if (!supplied) return false
  return hostTokenEquals(supplied, token)
}

/**
 * Reflect the caller's origin once per request, and only when it is on the
 * whitelist. Route modules also call `cors()`; it must not overwrite this with
 * `*` (a wildcard would let the browser hand the answer to the page whose origin
 * we just refused).
 */
export function applyCors(
  req: IncomingMessage,
  res: ServerResponse,
  opts: HostGateOptions = {},
): void {
  const origin = req.headers.origin
  if (origin) {
    res.setHeader('Vary', 'Origin')
    if (isAllowedOrigin(origin, opts)) {
      res.setHeader('Access-Control-Allow-Origin', normalizedOrigin(origin))
    }
  } else {
    res.setHeader('Access-Control-Allow-Origin', '*')
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS')
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, X-WAW-Token, Last-Event-ID',
  )
}

export function cors(res: ServerResponse): void {
  if (!res.getHeader('Access-Control-Allow-Origin')) {
    res.setHeader('Access-Control-Allow-Origin', '*')
  }
  if (!res.getHeader('Access-Control-Allow-Methods')) {
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS')
  }
  if (!res.getHeader('Access-Control-Allow-Headers')) {
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, X-WAW-Token, Last-Event-ID',
    )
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
