// 各前缀代理 controller 共用的转发与日志（/api/* → agent-service）。
import { createHash } from 'node:crypto'
import type { FastifyRequest } from 'fastify'
import type { ProxyService } from '../../business/proxy.service'
import type { GatewayConfig } from '../../config/config'
import { layerLogger } from '../../shared/logger'

const log = layerLogger('agent-proxy', 'http')

function treeRootId(body: unknown): string | undefined {
  if (!body || typeof body !== 'object') return undefined
  const root = (body as { root?: unknown }).root
  if (typeof root !== 'string' || !root.trim()) return undefined
  return createHash('sha256').update(root.trim()).digest('hex').slice(0, 12)
}

export abstract class AgentProxyBase {
  constructor(
    protected readonly proxy: ProxyService,
    protected readonly cfg: GatewayConfig,
  ) {}

  protected async forward(
    req: FastifyRequest,
    path: string,
    method: string,
    body?: unknown,
  ): Promise<{ status: number; body: unknown }> {
    const requestId = (req.headers['x-request-id'] as string | undefined) ?? req.id
    const started = Date.now()
    const isTree = path.startsWith('/tree/')
    const rootId = isTree ? treeRootId(body) : undefined
    log.info({ requestId, method, path, event: 'agent.proxy.start' }, 'forward to agent-service')
    if (isTree) {
      log.info(
        {
          requestId,
          method,
          treeMethod: path.slice('/tree/'.length),
          rootId,
          event: 'tree.proxy.start',
        },
        'tree proxy start',
      )
    }
    try {
      const result = await this.proxy.forward(this.cfg.agentServiceUrl, path, method, body, {
        authorization: req.headers.authorization,
        'x-request-id': requestId,
      })
      const ms = Date.now() - started
      log.info(
        {
          requestId,
          method,
          path,
          status: result.status,
          ms,
          event: 'agent.proxy.done',
        },
        'forward to agent-service done',
      )
      if (isTree) {
        log.info(
          {
            requestId,
            method,
            treeMethod: path.slice('/tree/'.length),
            rootId,
            status: result.status,
            ms,
            event: 'tree.proxy.done',
          },
          'tree proxy done',
        )
      }
      return result
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      const ms = Date.now() - started
      log.error(
        {
          requestId,
          method,
          path,
          err: error,
          ms,
          event: 'agent.proxy.failed',
        },
        'forward to agent-service failed',
      )
      if (isTree) {
        log.error(
          {
            requestId,
            method,
            treeMethod: path.slice('/tree/'.length),
            rootId,
            error,
            ms,
            event: 'tree.proxy.failed',
          },
          'tree proxy failed',
        )
      }
      throw err
    }
  }
}
