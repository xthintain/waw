// WebSocket 双向 gateway：
// - 握手校验 JWT（query token），按连接隔离 userId
// - run：创建/复用会话 → 运行 agent → 流式回推 token/done/error
// - interrupt：按 requestId 中断正在进行的 run
import type { Server, WebSocket } from 'ws'
import { Inject } from '@nestjs/common'
import {
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets'
import type { AgentControlMessage, AgentStreamEvent } from '@waw/shared-types'
import type { IncomingMessage } from 'node:http'
import { AgentRunner } from '../agents/agent-runner'
import { type SessionStore } from '../business/session-store'
import { type AgentConfig } from '../config/config'
import { rootLogger } from '../shared/logger'
import { WsAuthError, verifyWsToken } from '../shared/ws-auth'

const log = rootLogger.child({ module: 'agent-gateway' })

// 扩展 WebSocket 携带已验证用户与活跃 run
interface AuthedSocket extends WebSocket {
  userId?: string
  email?: string
}

@WebSocketGateway({ path: '/agent' })
export class AgentGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer()
  server!: Server

  // requestId → AbortController，用于中断
  private readonly activeRuns = new Map<string, AbortController>()

  constructor(
    private readonly runner: AgentRunner,
    @Inject('SessionStore') private readonly sessions: SessionStore,
    @Inject('AgentConfig') private readonly cfg: AgentConfig,
  ) {}

  handleConnection(client: AuthedSocket, extra?: IncomingMessage): void {
    try {
      const user = verifyWsToken(extra?.url, this.cfg.jwtSecret)
      client.userId = user.sub
      client.email = user.email
      log.info({ userId: user.sub, email: user.email }, 'ws connected')
    } catch (err) {
      const reason = err instanceof WsAuthError ? err.message : 'auth failed'
      log.warn({ reason }, 'ws connection rejected')
      client.close(4001, reason)
    }
  }

  handleDisconnect(client: AuthedSocket): void {
    log.info({ userId: client.userId, email: client.email }, 'ws disconnected')
  }

  @SubscribeMessage('agent')
  async handleAgent(client: AuthedSocket, payload: AgentControlMessage): Promise<void> {
    if (!client.userId) {
      // 未鉴权连接不应收到消息（已被 handleConnection 关闭），防御性返回
      log.warn('message from unauthorized socket, ignored')
      this.send(client, { type: 'error', message: 'unauthorized', requestId: '' })
      return
    }

    if (payload.type === 'interrupt') {
      log.info({ requestId: payload.requestId }, 'interrupt received')
      this.activeRuns.get(payload.requestId)?.abort()
      return
    }

    if (payload.type !== 'run') {
      log.warn({ msgType: (payload as { type?: string }).type }, 'unknown control message')
      return
    }

    const requestId = crypto.randomUUID()
    const session =
      this.sessions.get(client.userId, payload.sessionId) ?? this.sessions.create(client.userId)
    const ac = new AbortController()
    this.activeRuns.set(requestId, ac)
    log.info(
      { requestId, sessionId: session.id, userId: client.userId, inputLen: payload.input.length },
      'run started',
    )

    // 先回推会话信息，让前端绑定 sessionId/requestId
    this.send(client, {
      type: 'tool_call',
      tool: 'session',
      args: { sessionId: session.id, requestId },
      callId: 'session',
      requestId,
    })

    try {
      for await (const event of this.runner.run({
        input: payload.input,
        requestId,
        signal: ac.signal,
      })) {
        if (client.readyState !== OPEN) {
          ac.abort()
          break
        }
        this.send(client, event)
      }
      log.info({ requestId }, 'run completed')
    } catch (err) {
      log.error({ requestId, err: err instanceof Error ? err.message : String(err) }, 'run failed')
    } finally {
      this.activeRuns.delete(requestId)
    }
  }

  private send(client: WebSocket, event: AgentStreamEvent): void {
    if (client.readyState === OPEN) {
      client.send(JSON.stringify(event))
    }
  }
}

// ws.readyState 常量：0 CONNECTING / 1 OPEN / 2 CLOSING / 3 CLOSED
const OPEN = 1
