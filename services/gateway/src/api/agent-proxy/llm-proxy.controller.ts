// LLM Hub（供应商、模型与探测）：gateway 只做鉴权转发，业务在 agent-service。
import { Body, Controller, Delete, Get, Inject, Param, Post, Put, Req } from '@nestjs/common'
import type { FastifyRequest } from 'fastify'
import { AgentProxyBase } from './agent-proxy.base'
import { ProxyService } from '../../business/proxy.service'
import type { GatewayConfig } from '../../config/config'

@Controller('api')
export class LlmProxyController extends AgentProxyBase {
  constructor(proxy: ProxyService, @Inject('GatewayConfig') cfg: GatewayConfig) {
    super(proxy, cfg)
  }

  @Get('llm-hub/presets')
  listLlmPresets(@Req() req: FastifyRequest): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/llm-hub/presets', 'GET')
  }

  @Get('llm-hub')
  listLlmHub(@Req() req: FastifyRequest): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/llm-hub', 'GET')
  }

  @Post('llm-hub/from-preset')
  installLlmFromPreset(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/llm-hub/from-preset', 'POST', body)
  }

  @Post('llm-hub/providers')
  installLlmProvider(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/llm-hub/providers', 'POST', body)
  }

  @Put('llm-hub/providers/:id')
  updateLlmProvider(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/llm-hub/providers/${encodeURIComponent(id)}`, 'PUT', body)
  }

  @Delete('llm-hub/providers/:id')
  deleteLlmProvider(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/llm-hub/providers/${encodeURIComponent(id)}`, 'DELETE')
  }

  @Post('llm-hub/models')
  addLlmModel(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/llm-hub/models', 'POST', body)
  }

  @Put('llm-hub/models/:id')
  updateLlmModel(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/llm-hub/models/${encodeURIComponent(id)}`, 'PUT', body)
  }

  @Post('llm-hub/models/:id/activate')
  activateLlmModel(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/llm-hub/models/${encodeURIComponent(id)}/activate`, 'POST')
  }

  @Delete('llm-hub/models/:id')
  deleteLlmModel(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/llm-hub/models/${encodeURIComponent(id)}`, 'DELETE')
  }

  @Post('llm-hub/models/probe-chat')
  probeAllLlmModelsChat(@Req() req: FastifyRequest): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/llm-hub/models/probe-chat', 'POST')
  }

  @Post('llm-hub/models/:id/probe-chat')
  probeLlmModelChat(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/llm-hub/models/${encodeURIComponent(id)}/probe-chat`, 'POST')
  }

  @Post('llm-hub/providers/:id/models/remote')
  probeLlmProviderModels(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/llm-hub/providers/${encodeURIComponent(id)}/models/remote`, 'POST')
  }

  @Post('llm-hub/providers/:id/health')
  probeLlmProviderHealth(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, `/llm-hub/providers/${encodeURIComponent(id)}/health`, 'POST')
  }

  @Post('llm-hub/probe')
  probeLlmConnection(
    @Req() req: FastifyRequest,
    @Body() body: unknown,
  ): Promise<{ status: number; body: unknown }> {
    return this.forward(req, '/llm-hub/probe', 'POST', body)
  }
}
