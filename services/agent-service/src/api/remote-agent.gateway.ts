// 预装 Go remote-agent 逆向 WS：握手 token + hello，随后二进制帧 RPC。
import type { IncomingMessage } from 'node:http'
import type { RawData, Server, WebSocket } from 'ws'
import { Inject } from '@nestjs/common'
import { OnGatewayConnection, WebSocketGateway, WebSocketServer } from '@nestjs/websockets'
import { RemoteAgentHub } from '../business/remote/remote-agent-hub'
import { RemoteAgentTokenService } from '../business/remote/remote-agent-token.service'
import { rootLogger } from '../shared/logger'

const log = rootLogger.child({ module: 'remote-agent-gateway' })

@WebSocketGateway({ path: '/remote-agent', transports: ['websocket'] })
export class RemoteAgentGateway implements OnGatewayConnection {
  @WebSocketServer()
  server!: Server

  constructor(
    @Inject(RemoteAgentHub) private readonly hub: RemoteAgentHub,
    @Inject(RemoteAgentTokenService) private readonly tokens: RemoteAgentTokenService,
  ) {}

  handleConnection(client: WebSocket, extra?: IncomingMessage): void {
    try {
      const url = extra?.url ?? ''
      const q = new URL(url, 'http://localhost').searchParams
      const token = q.get('token') ?? q.get('access_token') ?? ''
      const claimedId = q.get('agentId') ?? q.get('agent_id') ?? undefined
      const verified = this.tokens.verify(token, claimedId ?? undefined)

      const onFirst = (raw: RawData): void => {
        client.off('message', onFirst)
        let workspace = '/'
        let hostname: string | undefined
        let agentId = verified.agentId
        try {
          const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw)
          // 允许裸 JSON hello，或长度前缀
          let jsonText = text
          const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw))
          if (buf.length >= 4) {
            const n = buf.readUInt32BE(0)
            if (n > 0 && n <= buf.length - 4) {
              jsonText = buf.subarray(4, 4 + n).toString('utf8')
            }
          }
          const hello = JSON.parse(jsonText) as {
            type?: string
            agentId?: string
            token?: string
            workspace?: string
            hostname?: string
          }
          if (hello.type === 'hello') {
            if (hello.token) this.tokens.verify(hello.token, hello.agentId ?? agentId)
            if (hello.agentId?.trim()) agentId = hello.agentId.trim()
            if (hello.workspace?.trim()) workspace = hello.workspace.trim()
            hostname = hello.hostname
          }
        } catch {
          // 无 hello 时仍用 query 入驻，workspace 未知则 /
        }
        this.hub.attach(agentId, client, { token, workspace, hostname })
        client.send(
          JSON.stringify({
            type: 'welcome',
            agentId,
            ok: true,
          }),
        )
      }
      client.on('message', onFirst)
      log.info(
        {
          agentId: verified.agentId,
          layer: 'remote',
          detail: 'basic',
          event: 'remote.ws.connecting',
        },
        'remote-agent ws connected, awaiting hello',
      )
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'auth failed'
      log.warn(
        { msg, layer: 'remote', detail: 'basic', event: 'remote.ws.rejected' },
        'remote-agent ws rejected',
      )
      client.close(4001, msg)
    }
  }
}
