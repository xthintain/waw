// 插件 Hub（MCP / skill / hook 的安装与激活）：gateway 只做鉴权转发，业务在 agent-service。
import { Body, Controller, Delete, Get, Inject, Param, Post, Put, Req } from '@nestjs/common'
import type { FastifyRequest } from 'fastify'
import { AgentProxyBase } from './agent-proxy.base'
import { ProxyService } from '../../business/proxy.service'
import type { GatewayConfig } from '../../config/config'

@Controller('api')
export class PluginsProxyController extends AgentProxyBase {
  constructor(proxy: ProxyService, @Inject('GatewayConfig') cfg: GatewayConfig) {
    super(proxy, cfg)
  }

  @Get('plugin-hub')
  listPluginHub(@Req() req: FastifyRequest): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/plugin-hub', 'GET')
  }

  @Post('plugin-hub/resolve-ref')
  resolvePluginRef(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/plugin-hub/resolve-ref', 'POST', body)
  }

  @Post('plugin-hub/search-ref')
  searchPluginRef(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/plugin-hub/search-ref', 'POST', body)
  }

  @Post('plugin-hub/market/search')
  searchPluginMarket(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/plugin-hub/market/search', 'POST', body)
  }

  @Post('plugin-hub/resolve-github')
  resolveGithubPlugin(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/plugin-hub/resolve-github', 'POST', body)
  }

  @Post('plugin-hub/install-github')
  installGithubPlugin(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/plugin-hub/install-github', 'POST', body)
  }

  @Post('plugin-hub/resolve-clawhub')
  resolveClawhubPlugin(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/plugin-hub/resolve-clawhub', 'POST', body)
  }

  @Post('plugin-hub/install-clawhub')
  installClawhubPlugin(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/plugin-hub/install-clawhub', 'POST', body)
  }

  @Post('plugin-hub/install-ref')
  installPluginRef(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/plugin-hub/install-ref', 'POST', body)
  }

  @Post('plugin-hub/install-host-dir')
  installHostDir(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/plugin-hub/install-host-dir', 'POST', body)
  }

  @Post('plugin-hub/agent/install')
  agentInstallPlugin(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/plugin-hub/agent/install', 'POST', body)
  }

  @Post('plugin-hub/reload')
  reloadPluginHub(@Req() req: FastifyRequest): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/plugin-hub/reload', 'POST')
  }

  @Post('plugin-hub/refresh-slots')
  refreshPluginSlots(@Req() req: FastifyRequest): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/plugin-hub/refresh-slots', 'POST')
  }

  @Post('plugin-hub/:id/reload')
  reloadPluginHubOne(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/plugin-hub/${encodeURIComponent(id)}/reload`, 'POST')
  }

  @Get('plugin-hub/:id')
  getPluginHub(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/plugin-hub/${encodeURIComponent(id)}`, 'GET')
  }

  @Post('plugin-hub')
  installPluginHub(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/plugin-hub', 'POST', body)
  }

  @Put('plugin-hub/:id')
  updatePluginHub(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/plugin-hub/${encodeURIComponent(id)}`, 'PUT', body)
  }

  @Delete('plugin-hub/:id')
  deletePluginHub(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/plugin-hub/${encodeURIComponent(id)}`, 'DELETE')
  }
}
