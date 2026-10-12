// 远端 agent 长度前缀 JSON 帧编解码 + 请求/响应匹配。
import { randomUUID } from 'node:crypto'
import type { Readable, Writable } from 'node:stream'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('remote-rpc-client', 'remote', 'basic')

export type RemoteRpcRequest = {
  id: string
  method: string
  token: string
  requestId?: string
  params?: unknown
}

export type RemoteRpcResponse = {
  id: string
  ok: boolean
  result?: unknown
  error?: string
}

const MAX_FRAME = 16 << 20

export function encodeFrame(payload: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  if (body.length > MAX_FRAME) throw new Error('frame too large')
  const hdr = Buffer.alloc(4)
  hdr.writeUInt32BE(body.length, 0)
  return Buffer.concat([hdr, body])
}

export class RemoteRpcClient {
  private buf = Buffer.alloc(0)
  private pending = new Map<
    string,
    { resolve: (r: RemoteRpcResponse) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
  >()
  private closed = false

  constructor(
    private readonly stdin: Writable,
    stdout: Readable,
    private readonly token: string,
  ) {
    stdout.on('data', (chunk: Buffer) => this.onData(chunk))
    stdout.on('end', () => this.failAll(new Error('remote agent stdout ended')))
    stdout.on('error', (err) => this.failAll(err instanceof Error ? err : new Error(String(err))))
  }

  async call(
    method: string,
    params?: unknown,
    opts?: { timeoutMs?: number; signal?: AbortSignal; id?: string; requestId?: string },
  ): Promise<RemoteRpcResponse> {
    if (this.closed) throw new Error('remote rpc closed')
    const id = opts?.id ?? randomUUID()
    const timeoutMs = opts?.timeoutMs ?? 60_000
    const req: RemoteRpcRequest = {
      id,
      method,
      token: this.token,
      requestId: opts?.requestId,
      params,
    }
    log.info(
      { id, method, requestId: opts?.requestId, event: 'remote.rpc.start' },
      'remote.rpc.start',
    )
    return new Promise<RemoteRpcResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        log.warn(
          { id, method, timeoutMs, requestId: opts?.requestId, event: 'remote.rpc.timeout' },
          'remote.rpc.timeout',
        )
        reject(new Error(`remote rpc timeout: ${method}`))
      }, timeoutMs)
      const onAbort = (): void => {
        this.pending.delete(id)
        clearTimeout(timer)
        void this.call('cancel', { id }, { timeoutMs: 5_000 }).catch(() => undefined)
        log.warn(
          { id, method, requestId: opts?.requestId, event: 'remote.rpc.aborted' },
          'remote.rpc.aborted',
        )
        reject(new Error('aborted'))
      }
      if (opts?.signal) {
        if (opts.signal.aborted) {
          clearTimeout(timer)
          log.warn(
            { id, method, requestId: opts?.requestId, event: 'remote.rpc.aborted' },
            'remote.rpc.aborted',
          )
          reject(new Error('aborted'))
          return
        }
        opts.signal.addEventListener('abort', onAbort, { once: true })
      }
      this.pending.set(id, {
        resolve: (r) => {
          opts?.signal?.removeEventListener('abort', onAbort)
          clearTimeout(timer)
          resolve(r)
        },
        reject: (e) => {
          opts?.signal?.removeEventListener('abort', onAbort)
          clearTimeout(timer)
          reject(e)
        },
        timer,
      })
      try {
        this.stdin.write(encodeFrame(req))
      } catch (err) {
        this.pending.delete(id)
        clearTimeout(timer)
        log.error(
          {
            id,
            method,
            requestId: opts?.requestId,
            event: 'remote.rpc.failed',
            err: err instanceof Error ? err.message : String(err),
          },
          'remote.rpc.failed',
        )
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    }).then(
      (resp) => {
        if (!resp.ok) {
          log.warn(
            {
              id,
              method,
              error: resp.error,
              requestId: opts?.requestId,
              event: 'remote.rpc.failed',
            },
            'remote.rpc.failed',
          )
        } else {
          log.info(
            { id, method, requestId: opts?.requestId, event: 'remote.rpc.done' },
            'remote.rpc.done',
          )
        }
        return resp
      },
      (err: Error) => {
        // 超时/中止/写失败已在上面各自记录；这里不重复记录非 timeout 的失败
        if (err.message !== `remote rpc timeout: ${method}` && !err.message.includes('aborted')) {
          log.warn({ id, method, err: err.message }, 'remote.rpc.failed')
        }
        throw err
      },
    )
  }

  close(): void {
    this.closed = true
    this.failAll(new Error('remote rpc closed'))
  }

  private onData(chunk: Buffer): void {
    this.buf = Buffer.concat([this.buf, chunk])
    for (;;) {
      if (this.buf.length < 4) return
      const n = this.buf.readUInt32BE(0)
      if (n <= 0 || n > MAX_FRAME) {
        this.failAll(new Error(`invalid frame size ${n}`))
        return
      }
      if (this.buf.length < 4 + n) return
      const body = this.buf.subarray(4, 4 + n)
      this.buf = this.buf.subarray(4 + n)
      let resp: RemoteRpcResponse
      try {
        resp = JSON.parse(body.toString('utf8')) as RemoteRpcResponse
      } catch {
        continue
      }
      const p = this.pending.get(resp.id)
      if (!p) continue
      this.pending.delete(resp.id)
      clearTimeout(p.timer)
      p.resolve(resp)
    }
  }

  private failAll(err: Error): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer)
      p.reject(err)
    }
    this.pending.clear()
    log.warn({ err: err.message }, 'remote.rpc.failAll')
  }
}
