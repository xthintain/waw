// 同源 /agent → agent-service WebSocket 反代。
import { request as httpRequest } from 'node:http'
import type { IncomingMessage, Server } from 'node:http'
import type { Duplex } from 'node:stream'
import { URL } from 'node:url'
import { layerLogger } from './logger'
import { redactUrlPath } from './redact-url'

const log = layerLogger('proxy-agent-ws', 'ws')

/** 仅测试注入用：默认写统一 logger。 */
export interface WsProxyLogger {
  info: (fields: Record<string, unknown>, msg?: string) => void
  error: (fields: Record<string, unknown>, msg?: string) => void
}

function headerLines(headers: IncomingMessage['headers']): string {
  const lines: string[] = []
  for (const [key, value] of Object.entries(headers)) {
    if (value == null) continue
    if (Array.isArray(value)) {
      for (const item of value) lines.push(`${key}: ${item}`)
    } else {
      lines.push(`${key}: ${value}`)
    }
  }
  return lines.join('\r\n')
}

export function attachAgentWsProxy(
  server: Server,
  agentServiceUrl: string,
  logger: WsProxyLogger = log,
): void {
  const target = new URL(agentServiceUrl)

  server.prependListener('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const path = req.url ?? ''
    if (!path.startsWith('/agent')) return

    // 升级 URL 携带 `?token=<access jwt>`：上游必须收到原样 query，日志只记 pathname。
    const logPath = redactUrlPath(path)
    const requestId = req.headers['x-request-id'] ?? 'unknown'
    logger.info(
      { requestId, path: logPath, event: 'agentWs.upgrade.start' },
      'ws upgrade to agent-service',
    )

    // requestId 透传：入站若有 x-request-id，带给 agent-service WS 网关
    const headers: Record<string, string | string[] | undefined> = {
      ...req.headers,
      host: target.host,
    }
    const incomingReqId = req.headers['x-request-id']
    if (incomingReqId && !headers['x-request-id']) {
      headers['x-request-id'] = incomingReqId
    }
    const proxyReq = httpRequest({
      hostname: target.hostname,
      port: target.port || 80,
      path,
      method: req.method,
      headers,
    })

    proxyReq.on('upgrade', (proxyRes, proxySocket, proxyHead) => {
      logger.info(
        { requestId, path: logPath, event: 'agentWs.upgrade.done' },
        'ws upgrade established',
      )
      socket.write(`HTTP/1.1 101 Switching Protocols\r\n${headerLines(proxyRes.headers)}\r\n\r\n`)
      if (head.length) proxySocket.write(head)
      if (proxyHead.length) socket.write(proxyHead)
      proxySocket.pipe(socket)
      socket.pipe(proxySocket)
    })
    proxyReq.on('error', (err) => {
      logger.error(
        { requestId, path: logPath, err: err.message, event: 'agentWs.upgrade.failed' },
        'ws upgrade failed',
      )
      socket.destroy()
    })
    proxyReq.end()
  })
}
