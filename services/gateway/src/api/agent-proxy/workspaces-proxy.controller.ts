// 工作区 Project：gateway 只做鉴权转发，业务在 agent-service。
import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common'
import type { FastifyRequest } from 'fastify'
import { AgentProxyBase } from './agent-proxy.base'
import { ProxyService } from '../../business/proxy.service'
import type { GatewayConfig } from '../../config/config'

@Controller('api')
export class WorkspacesProxyController extends AgentProxyBase {
  constructor(proxy: ProxyService, @Inject('GatewayConfig') cfg: GatewayConfig) {
    super(proxy, cfg)
  }

  @Get('workspaces')
  listWorkspaces(
    @Req() req: FastifyRequest,
    @Query('includeArchived') includeArchived?: string,
  ): Promise<{ status: number; body: unknown }> {
    const q = includeArchived ? `?includeArchived=${encodeURIComponent(includeArchived)}` : ''
    return this.forward(req, `/workspaces${q}`, 'GET')
  }

  @Post('workspaces')
  createWorkspace(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/workspaces', 'POST', body)
  }

  /** 须在 workspaces/:id 之前，否则 browse 会被当成 id */
  @Get('workspaces/browse')
  browseWorkspaces(
    @Req() req: FastifyRequest,
    @Query('path') path?: string,
  ): Promise<{ status: number; body: unknown }> {
    const q = path != null && path !== '' ? `?path=${encodeURIComponent(path)}` : ''
    return this.forward(req, `/workspaces/browse${q}`, 'GET')
  }

  @Post('workspaces/directories')
  createWorkspaceDirectory(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/workspaces/directories', 'POST', body)
  }

  @Get('workspaces/:id')
  getWorkspace(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/workspaces/${encodeURIComponent(id)}`, 'GET')
  }

  @Patch('workspaces/:id')
  updateWorkspace(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/workspaces/${encodeURIComponent(id)}`, 'PATCH', body)
  }

  @Delete('workspaces/:id')
  removeWorkspace(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/workspaces/${encodeURIComponent(id)}`, 'DELETE')
  }

  @Post('workspaces/:id/sessions')
  createWorkspaceSession(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/workspaces/${encodeURIComponent(id)}/sessions`, 'POST', body)
  }
}
