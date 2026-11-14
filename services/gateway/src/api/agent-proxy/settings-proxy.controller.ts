// 工作区设置：gateway 只做鉴权转发，业务在 agent-service。
import { Body, Controller, Get, Inject, Put, Req } from '@nestjs/common'
import type { FastifyRequest } from 'fastify'
import { AgentProxyBase } from './agent-proxy.base'
import { ProxyService } from '../../business/proxy.service'
import type { GatewayConfig } from '../../config/config'

@Controller('api')
export class SettingsProxyController extends AgentProxyBase {
  constructor(proxy: ProxyService, @Inject('GatewayConfig') cfg: GatewayConfig) {
    super(proxy, cfg)
  }

  @Get('settings')
  getSettings(@Req() req: FastifyRequest): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/settings', 'GET')
  }

  @Put('settings')
  putSettings(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/settings', 'PUT', body)
  }

  // —— 工程树（bdy-core）代理：/api/tree/* → agent-service /tree/*
}
