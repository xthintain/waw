// 工作流校验、运行与模板：gateway 只做鉴权转发，业务在 agent-service。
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
export class WorkflowsProxyController extends AgentProxyBase {
  constructor(proxy: ProxyService, @Inject('GatewayConfig') cfg: GatewayConfig) {
    super(proxy, cfg)
  }

  @Post('workflows/validate')
  validateWorkflow(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/workflows/validate', 'POST', body)
  }

  @Get('workflows/object_info')
  workflowObjectInfo(@Req() req: FastifyRequest): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/workflows/object_info', 'GET')
  }

  @Get('workflows/object_info/:classType')
  workflowObjectInfoOne(
    @Req() req: FastifyRequest,
    @Param('classType') classType: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/workflows/object_info/${encodeURIComponent(classType)}`, 'GET')
  }

  @Post('workflows/runs')
  createWorkflowRun(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/workflows/runs', 'POST', body)
  }

  @Get('workflows/runs')
  listWorkflowRuns(
    @Req() req: FastifyRequest,
    @Query('limit') limit?: string,
    @Query('sessionId') sessionId?: string,
  ): Promise<{ status: number; body: unknown }> {
    const q = new URLSearchParams()
    if (limit) q.set('limit', limit)
    if (sessionId) q.set('sessionId', sessionId)
    const qs = q.toString()
    return this.forward(req, `/workflows/runs${qs ? `?${qs}` : ''}`, 'GET')
  }

  @Get('workflows/runs/:id')
  getWorkflowRun(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/workflows/runs/${encodeURIComponent(id)}`, 'GET')
  }

  @Get('workflows/runs/:id/detail')
  getWorkflowRunDetail(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/workflows/runs/${encodeURIComponent(id)}/detail`, 'GET')
  }

  @Post('workflows/runs/:id/cancel')
  cancelWorkflowRun(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/workflows/runs/${encodeURIComponent(id)}/cancel`, 'POST')
  }

  @Get('workflows/templates')
  listWorkflowTemplates(@Req() req: FastifyRequest): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/workflows/templates', 'GET')
  }

  @Post('workflows/templates')
  createWorkflowTemplate(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/workflows/templates', 'POST', body)
  }

  @Post('workflows/templates/:id/launch')
  launchWorkflowTemplate(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/workflows/templates/${encodeURIComponent(id)}/launch`, 'POST')
  }

  @Get('workflows/templates/:id')
  getWorkflowTemplate(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/workflows/templates/${encodeURIComponent(id)}`, 'GET')
  }

  @Patch('workflows/templates/:id')
  updateWorkflowTemplate(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/workflows/templates/${encodeURIComponent(id)}`, 'PATCH', body)
  }

  @Delete('workflows/templates/:id')
  deleteWorkflowTemplate(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/workflows/templates/${encodeURIComponent(id)}`, 'DELETE')
  }
}
