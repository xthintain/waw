// 同源 /agent → agent-service WebSocket 反代。
import { request as httpRequest } from 'node:http'
import type { IncomingMessage, Server } from 'node:http'
import type { Duplex } from 'node:stream'
import { URL } from 'node:url'
import { layerLogger } from './logger'

const log = layerLogger('proxy-agent-ws', 'ws')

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

export function attachAgentWsProxy(server: Server, agentServiceUrl: string): void {
  const target = new URL(agentServiceUrl)

  server.prependListener('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const path = req.url ?? ''
    if (!path.startsWith('/agent')) return

    const requestId = req.headers['x-request-id'] ?? 'unknown'
    log.info({ requestId, path, event: 'agentWs.upgrade.start' }, 'ws upgrade to agent-service')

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
      log.info({ requestId, path, event: 'agentWs.upgrade.done' }, 'ws upgrade established')
      socket.write(`HTTP/1.1 101 Switching Protocols\r\n${headerLines(proxyRes.headers)}\r\n\r\n`)
      if (head.length) proxySocket.write(head)
      if (proxyHead.length) socket.write(proxyHead)
      proxySocket.pipe(socket)
      socket.pipe(proxySocket)
    })
    proxyReq.on('error', (err) => {
      log.error(
        { requestId, path, err: err.message, event: 'agentWs.upgrade.failed' },
        'ws upgrade failed',
      )
      socket.destroy()
    })
    proxyReq.end()
  })
}
