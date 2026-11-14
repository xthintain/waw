// 会话、运行中状态与定时任务：gateway 只做鉴权转发，业务在 agent-service。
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
export class SessionsProxyController extends AgentProxyBase {
  constructor(proxy: ProxyService, @Inject('GatewayConfig') cfg: GatewayConfig) {
    super(proxy, cfg)
  }

  @Get('sessions/running')
  sessionsRunning(@Req() req: FastifyRequest): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/sessions/running', 'GET')
  }

  @Get('sessions/:id/context')
  sessionContext(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/sessions/${encodeURIComponent(id)}/context`, 'GET')
  }

  /** `/loop` 面板：本会话的定时任务（`cmd::scheduler` 的内存登记表）。 */
  @Get('sessions/:id/schedules')
  sessionSchedules(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/sessions/${encodeURIComponent(id)}/schedules`, 'GET')
  }

  @Delete('sessions/:id/schedules/:jobId')
  cancelSessionSchedule(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
    @Param('jobId') jobId: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(
      req,
      `/sessions/${encodeURIComponent(id)}/schedules/${encodeURIComponent(jobId)}`,
      'DELETE',
    )
  }

  @Get('sessions')
  listSessions(
    @Req() req: FastifyRequest,
    @Query('includeArchived') includeArchived?: string,
  ): Promise<{ status: number; body: unknown }> {
    const q = includeArchived ? `?includeArchived=${encodeURIComponent(includeArchived)}` : ''
    return this.forward(req, `/sessions${q}`, 'GET')
  }

  @Post('sessions')
  createSession(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/sessions', 'POST', body)
  }

  @Patch('sessions/:id')
  patchSession(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/sessions/${encodeURIComponent(id)}`, 'PATCH', body)
  }

  @Post('sessions/:id/archive')
  archiveSession(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/sessions/${encodeURIComponent(id)}/archive`, 'POST')
  }

  @Post('sessions/:id/unarchive')
  unarchiveSession(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/sessions/${encodeURIComponent(id)}/unarchive`, 'POST')
  }

  @Delete('sessions/:id')
  deleteSession(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/sessions/${encodeURIComponent(id)}`, 'DELETE')
  }

  @Delete('sessions')
  clearSessions(@Req() req: FastifyRequest): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/sessions', 'DELETE')
  }
}
