// 工程树（/tree/* → agent-service）：gateway 只做鉴权转发，业务在 agent-service。
import { Body, Controller, Inject, Post, Req } from '@nestjs/common'
import type { FastifyRequest } from 'fastify'
import { AgentProxyBase } from './agent-proxy.base'
import { ProxyService } from '../../business/proxy.service'
import type { GatewayConfig } from '../../config/config'

@Controller('api')
export class BdyProxyController extends AgentProxyBase {
  constructor(proxy: ProxyService, @Inject('GatewayConfig') cfg: GatewayConfig) {
    super(proxy, cfg)
  }

  @Post('tree/init')
  treeInit(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/tree/init', 'POST', body)
  }

  @Post('tree/status')
  treeStatus(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/tree/status', 'POST', body)
  }

  @Post('tree/add')
  treeAdd(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/tree/add', 'POST', body)
  }

  @Post('tree/snapshot')
  treeSnapshot(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/tree/snapshot', 'POST', body)
  }

  @Post('tree/list')
  treeList(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/tree/list', 'POST', body)
  }

  @Post('tree/timeline-status')
  treeTimelineStatus(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/tree/timeline-status', 'POST', body)
  }

  @Post('tree/switch')
  treeSwitch(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/tree/switch', 'POST', body)
  }

  @Post('tree/checkout')
  treeCheckout(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/tree/checkout', 'POST', body)
  }

  @Post('tree/netdisk/status')
  treeNetdiskStatus(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/tree/netdisk/status', 'POST', body)
  }

  @Post('tree/netdisk/audit')
  treeNetdiskAudit(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/tree/netdisk/audit', 'POST', body)
  }

  @Post('tree/netdisk/auth/begin')
  treeNetdiskAuthBegin(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/tree/netdisk/auth/begin', 'POST', body)
  }

  @Post('tree/netdisk/auth/poll')
  treeNetdiskAuthPoll(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/tree/netdisk/auth/poll', 'POST', body)
  }

  @Post('tree/netdisk/auth/import')
  treeNetdiskAuthImport(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/tree/netdisk/auth/import', 'POST', body)
  }

  @Post('tree/netdisk/sync')
  treeNetdiskSync(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/tree/netdisk/sync', 'POST', body)
  }
}
