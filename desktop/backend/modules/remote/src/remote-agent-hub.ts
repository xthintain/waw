// 预装 Go agent WS 注册表：agent 逆向连入后按 agentId 路由帧 RPC。
import { randomUUID } from 'node:crypto'
import { Injectable } from '@nestjs/common'
import type { WebSocket } from 'ws'
import { rootLogger } from '@desktop/shared/logger'
import type { RemoteRpcResponse } from './remote-rpc.client'

const log = rootLogger.child({ module: 'remote-agent-hub' })

type Pending = {
  resolve: (r: RemoteRpcResponse) => void
  reject: (e: Error) => void
  timer: NodeJS.Timeout
}

export type RemoteAgentSession = {
  agentId: string
  token: string
  workspace: string
  hostname?: string
  ws: WebSocket
  connectedAt: string
}

@Injectable()
export class RemoteAgentHub {
  private readonly byId = new Map<string, RemoteAgentSession>()
  private readonly pending = new Map<string, Pending>()

  listOnline(): Array<{
    agentId: string
    workspace: string
    hostname?: string
    connectedAt: string
  }> {
    return [...this.byId.values()].map((s) => ({
      agentId: s.agentId,
      workspace: s.workspace,
      hostname: s.hostname,
      connectedAt: s.connectedAt,
    }))
  }

  get(agentId: string): RemoteAgentSession | undefined {
    return this.byId.get(agentId)
  }

  attach(
    agentId: string,
    ws: WebSocket,
    meta: { token: string; workspace: string; hostname?: string },
  ): void {
    const prev = this.byId.get(agentId)
    if (prev && prev.ws !== ws) {
      try {
        prev.ws.close(4000, 'replaced')
      } catch {
        // ignore
      }
    }
    const session: RemoteAgentSession = {
      agentId,
      token: meta.token,
      workspace: meta.workspace,
      hostname: meta.hostname,
      ws,
      connectedAt: new Date().toISOString(),
    }
    this.byId.set(agentId, session)
    ws.on('message', (data, isBinary) => {
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer)
      this.onMessage(buf, Boolean(isBinary))
    })
    ws.on('close', () => {
      const cur = this.byId.get(agentId)
      if (cur?.ws === ws) this.byId.delete(agentId)
      log.info(
        { agentId, layer: 'remote', detail: 'basic', event: 'remote.offline' },
        'remote agent disconnected',
      )
    })
    log.info(
      {
        agentId,
        workspace: meta.workspace,
        layer: 'remote',
        detail: 'basic',
        event: 'remote.online',
      },
      'remote agent online',
    )
  }

  async call(
    agentId: string,
    method: string,
    params?: unknown,
    opts?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<RemoteRpcResponse> {
    const session = this.byId.get(agentId)
    if (!session) throw new Error(`remote agent offline: ${agentId}`)
    const id = randomUUID()
    const timeoutMs = opts?.timeoutMs ?? 60_000
    // WS 每条消息已自带边界：发裸 JSON（与 Go serveWS 一致）；stdio 仍用长度前缀帧。
    const payload = Buffer.from(
      JSON.stringify({
        id,
        method,
        token: session.token,
        params,
      }),
      'utf8',
    )
    return new Promise<RemoteRpcResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`remote agent rpc timeout: ${method}`))
      }, timeoutMs)
      const onAbort = (): void => {
        this.pending.delete(id)
        clearTimeout(timer)
        reject(new Error('aborted'))
      }
      if (opts?.signal) {
        if (opts.signal.aborted) {
          clearTimeout(timer)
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
        session.ws.send(payload)
      } catch (err) {
        this.pending.delete(id)
        clearTimeout(timer)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  private onMessage(buf: Buffer, _isBinary: boolean): void {
    // 支持裸 JSON（hello 已在 gateway 处理）或长度前缀帧
    let jsonBuf = buf
    if (buf.length >= 4) {
      const n = buf.readUInt32BE(0)
      if (n > 0 && n <= buf.length - 4 && n < 16 << 20) {
        jsonBuf = buf.subarray(4, 4 + n)
      }
    }
    let resp: RemoteRpcResponse
    try {
      resp = JSON.parse(jsonBuf.toString('utf8')) as RemoteRpcResponse
    } catch {
      return
    }
    if (!resp.id) return
    const p = this.pending.get(resp.id)
    if (!p) return
    this.pending.delete(resp.id)
    clearTimeout(p.timer)
    p.resolve(resp)
  }
}
