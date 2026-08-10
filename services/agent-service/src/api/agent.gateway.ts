import { randomUUID } from 'node:crypto'
import type { Server, WebSocket } from 'ws'
import {
  OnGatewayConnection,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets'
import type { AgentControlMessage, AgentStreamEvent } from '@waw/shared-types'
import { runAgent } from '../agents/agent-graph'

// WebSocket 双向 gateway：浏览器发 run/interrupt/hitl_response，服务端流式回推 token/tool_*/done/error
@WebSocketGateway({ path: '/agent' })
export class AgentGateway implements OnGatewayConnection {
  @WebSocketServer()
  server!: Server

  handleConnection(_client: WebSocket): void {
    // TODO: 从 query token 校验 JWT，记录连接
  }

  @SubscribeMessage('agent')
  async handleAgent(client: WebSocket, payload: AgentControlMessage): Promise<void> {
    if (payload.type !== 'run') return
    const requestId = randomUUID()
    try {
      const { tokens } = await runAgent({ input: payload.input, agentId: payload.agentId })
      for (const token of tokens) {
        this.send(client, { type: 'token', text: `${token} `, requestId })
      }
      this.send(client, { type: 'done', requestId })
    } catch (err) {
      this.send(client, {
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
        requestId,
      })
    }
  }

  private send(client: WebSocket, event: AgentStreamEvent): void {
    client.send(JSON.stringify(event))
  }
}
