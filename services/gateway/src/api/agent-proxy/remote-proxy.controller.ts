// SSH 远程目标与远端 agent：gateway 只做鉴权转发，业务在 agent-service。
import { Body, Controller, Delete, Get, Inject, Param, Patch, Post, Req } from '@nestjs/common'
import type { FastifyRequest } from 'fastify'
import { AgentProxyBase } from './agent-proxy.base'
import { ProxyService } from '../../business/proxy.service'
import type { GatewayConfig } from '../../config/config'

@Controller('api')
export class RemoteProxyController extends AgentProxyBase {
  constructor(proxy: ProxyService, @Inject('GatewayConfig') cfg: GatewayConfig) {
    super(proxy, cfg)
  }

  @Get('remote-targets')
  listRemoteTargets(@Req() req: FastifyRequest): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/remote-targets', 'GET')
  }

  @Post('remote-targets')
  createRemoteTarget(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/remote-targets', 'POST', body)
  }

  @Patch('remote-targets/:id')
  updateRemoteTarget(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/remote-targets/${encodeURIComponent(id)}`, 'PATCH', body)
  }

  @Delete('remote-targets/:id')
  removeRemoteTarget(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/remote-targets/${encodeURIComponent(id)}`, 'DELETE')
  }

  @Post('remote-targets/:id/test')
  testRemoteTarget(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/remote-targets/${encodeURIComponent(id)}/test`, 'POST')
  }

  @Post('remote-targets/:id/disconnect')
  disconnectRemoteTarget(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/remote-targets/${encodeURIComponent(id)}/disconnect`, 'POST')
  }

  @Get('remote-agents/online')
  listOnlineRemoteAgents(@Req() req: FastifyRequest): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/remote-agents/online', 'GET')
  }

  @Post('remote-agents/tokens')
  issueRemoteAgentToken(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/remote-agents/tokens', 'POST', body)
  }
}
