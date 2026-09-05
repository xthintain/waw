// 展示预览二进制代理：JSON ProxyService 会破坏图片字节，这里单独 pipe。
import { Controller, Get, Inject, Param, Req, Res } from '@nestjs/common'
import type { FastifyReply, FastifyRequest } from 'fastify'
import type { GatewayConfig } from '../config/config'
import { layerLogger } from '../shared/logger'

const log = layerLogger('present-proxy', 'http')

@Controller('api/present')
export class PresentProxyController {
  constructor(@Inject('GatewayConfig') private readonly cfg: GatewayConfig) {}

  @Get(':callId/:itemId')
  async preview(
    @Req() req: FastifyRequest,
    @Param('callId') callId: string,
    @Param('itemId') itemId: string,
    @Res({ passthrough: false }) reply: FastifyReply,
  ): Promise<void> {
    const requestId = (req.headers['x-request-id'] as string | undefined) ?? req.id ?? 'unknown'
    const url = `${this.cfg.agentServiceUrl}/present/${encodeURIComponent(callId)}/${encodeURIComponent(itemId)}`
    const auth = req.headers.authorization
    log.debug({ requestId, callId, itemId, event: 'present.proxy.start' }, 'present preview proxy')
    const res = await fetch(url, {
      headers: {
        ...(auth ? { authorization: Array.isArray(auth) ? auth[0]! : auth } : {}),
        'x-request-id': requestId,
      },
    })
    const buf = Buffer.from(await res.arrayBuffer())
    reply.status(res.status)
    const ct = res.headers.get('content-type')
    if (ct) reply.header('content-type', ct)
    const cd = res.headers.get('content-disposition')
    if (cd) reply.header('content-disposition', cd)
    return reply.send(buf)
  }
}
