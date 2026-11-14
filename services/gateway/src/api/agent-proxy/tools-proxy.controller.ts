// agent 与工具目录：gateway 只做鉴权转发，业务在 agent-service。
import { Controller, Get, Inject, Req } from '@nestjs/common'
import type { FastifyRequest } from 'fastify'
import { AgentProxyBase } from './agent-proxy.base'
import { ProxyService } from '../../business/proxy.service'
import type { GatewayConfig } from '../../config/config'

@Controller('api')
export class ToolsProxyController extends AgentProxyBase {
  constructor(proxy: ProxyService, @Inject('GatewayConfig') cfg: GatewayConfig) {
    super(proxy, cfg)
  }

  @Get('agents')
  listAgents(@Req() req: FastifyRequest): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/agents', 'GET')
  }

  @Get('tools')
  listTools(@Req() req: FastifyRequest): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/tools', 'GET')
  }
}
