/**
 * The JSON/HTTP plumbing shared by the host's route modules.
 *
 * Extracted from `http-host.ts` so a route module (the remote control plane)
 * can be exercised in isolation without importing — and therefore starting — the
 * server. Behaviour is unchanged: CORS is uniform, a malformed body reads as
 * `{}`, and a body that exceeds its limit is refused while it is still streaming.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'

export function cors(res: ServerResponse): void {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')
}

export async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(Buffer.from(chunk))
  if (chunks.length === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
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
