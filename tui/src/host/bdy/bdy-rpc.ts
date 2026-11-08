// stdio JSON-RPC for native/bdy-core: 4-byte big-endian body length, then a
// UTF-8 JSON body, matched by request `id`.
//
// The Go side answers one frame per request and serialises every tree call
// behind a process-wide mutex, so a caller that sends two requests at once gets
// them run one after another — `bdy-core.ts` keeps its own queue so a slow
// snapshot cannot make a later request look stuck.
import { randomUUID } from 'node:crypto'
import type { Readable, Writable } from 'node:stream'

/**
 * Both sides cap frames at 16 MiB.
 *
 * The failure is asymmetric, which is why the request side is checked here: an
 * oversized REQUEST is rejected before the write (the caller sees this error),
 * while Go silently drops an oversized RESPONSE and the caller only meets its
 * timeout. Sizes for anything that embeds a conversation are therefore checked
 * before the RPC in `bdy-conversation.ts`.
 */
export const MAX_FRAME = 16 << 20

export const DEFAULT_TIMEOUT_MS = 60_000

/**
 * The request outlived its budget. Typed so the core can tell "this one may
 * still be running inside Go" (and recycle the child) from a Go-side error.
 */
export class BdyTimeoutError extends Error {
  constructor(
    readonly method: string,
    readonly timeoutMs: number,
  ) {
    super(`${method} timed out after ${timeoutMs}ms`)
    this.name = 'BdyTimeoutError'
  }
}

export type BdyResponse = {
  id: string
  ok: boolean
  result?: unknown
  error?: string
}

export function encodeFrame(payload: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  if (body.length > MAX_FRAME) {
    const mb = (body.length / (1 << 20)).toFixed(1)
    throw new Error(`bdy 帧过大（${mb} MiB，上限 16 MiB）；对话或快照内容太大，请先压缩会话`)
  }
  const header = Buffer.alloc(4)
  header.writeUInt32BE(body.length, 0)
  return Buffer.concat([header, body])
}

type Pending = {
  resolve: (response: BdyResponse) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

export class BdyRpcClient {
  private buffer = Buffer.alloc(0)
  private readonly pending = new Map<string, Pending>()
  private closed = false

  constructor(
    private readonly stdin: Writable,
    stdout: Readable,
    private readonly token: string,
  ) {
    stdout.on('data', (chunk: Buffer) => this.onData(chunk))
    stdout.on('end', () => this.failAll(new Error('bdy-core stdout ended')))
    stdout.on('error', (error) => {
      this.failAll(error instanceof Error ? error : new Error(String(error)))
    })
  }

  /** Sends one frame and resolves its `result`, or throws the Go-side error. */
  async call(
    method: string,
    params?: unknown,
    opts?: { timeoutMs?: number; requestId?: string },
  ): Promise<unknown> {
    if (this.closed) throw new Error('bdy-core rpc closed')
    const id = randomUUID()
    const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS
    const response = await new Promise<BdyResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new BdyTimeoutError(method, timeoutMs))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      try {
        this.stdin.write(
          encodeFrame({
            id,
            method,
            token: this.token,
            ...(opts?.requestId ? { requestId: opts.requestId } : {}),
            ...(params === undefined ? {} : { params }),
          }),
        )
      } catch (error) {
        this.pending.delete(id)
        clearTimeout(timer)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
    if (!response.ok) throw new Error(response.error || `${method} failed`)
    return response.result
  }

  close(): void {
    this.closed = true
    this.failAll(new Error('bdy-core rpc closed'))
  }

  private onData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk])
    for (;;) {
      if (this.buffer.length < 4) return
      const size = this.buffer.readUInt32BE(0)
      if (size <= 0 || size > MAX_FRAME) {
        this.failAll(new Error(`invalid bdy frame size ${size}`))
        return
      }
      if (this.buffer.length < 4 + size) return
      const body = this.buffer.subarray(4, 4 + size)
      this.buffer = this.buffer.subarray(4 + size)
      let response: BdyResponse
      try {
        response = JSON.parse(body.toString('utf8')) as BdyResponse
      } catch {
        // A malformed frame cannot be matched to a request; the caller's own
        // timeout is the only way out, so keep reading the next one.
        continue
      }
      const pending = this.pending.get(response.id)
      if (!pending) continue
      this.pending.delete(response.id)
      clearTimeout(pending.timer)
      pending.resolve(response)
    }
  }

  private failAll(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
  }
}
