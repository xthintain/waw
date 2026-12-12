// The TS side of the single bdy-core child owned by native/waw-tools.
//
// BdyCore still owns the queue and the exact timeout/recycle rule; this
// transport only forwards one request and maps the native timeout marker back
// to BdyTimeoutError so the queue can recycle the child before the next call.
import type { BdyTransport } from '../bdy/bdy-core.js'
import { BdyTimeoutError, DEFAULT_TIMEOUT_MS } from '../bdy/bdy-rpc.js'
import type { WawTools } from './waw-tools.js'

const TRANSPORT_SLACK_MS = 5_000

export class NativeBdyTransport implements BdyTransport {
  constructor(
    private readonly tools: WawTools,
    private readonly configDir: string,
  ) {}

  async call<T>(
    method: string,
    params?: unknown,
    opts?: { timeoutMs?: number; recycleOnTimeout?: boolean },
  ): Promise<T> {
    const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS
    try {
      return (await this.tools.request(
        'bdy.rpc',
        {
          configDir: this.configDir,
          method,
          ...(params === undefined ? {} : { params }),
          timeoutMs,
          recycleOnTimeout: opts?.recycleOnTimeout === true,
        },
        timeoutMs + TRANSPORT_SLACK_MS,
      )) as T
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const prefix = '__bdy_timeout__:'
      if (message.includes(prefix)) {
        throw new BdyTimeoutError(method, timeoutMs)
      }
      throw error
    }
  }

  async stopAndWait(): Promise<void> {
    await this.tools.request('bdy.stop', {}, TRANSPORT_SLACK_MS)
  }
}
