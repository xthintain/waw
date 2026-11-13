import {
  Body,
  Controller,
  Delete,
  Get,
  HttpException,
  Inject,
  Param,
  Post,
  Put,
} from '@nestjs/common'
import type {
  AddLlmModelRequest,
  InstallLlmFromPresetRequest,
  InstallLlmFromPresetResult,
  InstallLlmProviderRequest,
  LlmHubSnapshot,
  LlmModelEntry,
  LlmProbeChatBatchResult,
  LlmProbeChatResult,
  LlmProviderEntry,
  LlmProviderPresetDto,
  UpdateLlmModelRequest,
  UpdateLlmProviderRequest,
} from '@desktop/shared-types'
import { LlmHubService } from '@desktop/llm-hub/llm-hub.service'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('llm-hub-controller', 'llm', 'basic')

@Controller('llm-hub')
export class LlmHubController {
  constructor(@Inject(LlmHubService) private readonly hub: LlmHubService) {}

  @Get('presets')
  listPresets(): LlmProviderPresetDto[] {
    const presets = this.hub.listPresets()
    log.debug({ count: presets.length }, 'llm-hub presets list')
    return presets
  }

  @Get()
  async snapshot(): Promise<LlmHubSnapshot> {
    return this.wrap(() => this.hub.snapshot())
  }

  @Post('from-preset')
  async installFromPreset(
    @Body() body: InstallLlmFromPresetRequest,
  ): Promise<InstallLlmFromPresetResult> {
    log.info({ presetId: body.presetId }, 'llm-hub install from preset')
    return this.wrap(() => this.hub.installFromPreset(body))
  }

  @Post('providers')
  async installProvider(@Body() body: InstallLlmProviderRequest): Promise<LlmProviderEntry> {
    log.info({ name: body.name }, 'llm-hub install provider')
    return this.wrap(() => this.hub.installCustom(body))
  }

  @Put('providers/:id')
  async updateProvider(
    @Param('id') id: string,
    @Body() body: UpdateLlmProviderRequest,
  ): Promise<LlmProviderEntry> {
    log.info({ id }, 'llm-hub update provider')
    return this.wrap(() => this.hub.updateProvider(id, body))
  }

  @Delete('providers/:id')
  async removeProvider(@Param('id') id: string): Promise<{ ok: true }> {
    log.info({ id }, 'llm-hub remove provider')
    return this.wrap(async () => {
      await this.hub.removeProvider(id)
      return { ok: true as const }
    })
  }

  @Post('models')
  async addModel(@Body() body: AddLlmModelRequest): Promise<LlmModelEntry> {
    log.info({ providerId: body.providerId, modelId: body.modelId }, 'llm-hub add model')
    return this.wrap(() => this.hub.addModel(body))
  }

  @Put('models/:id')
  async updateModel(
    @Param('id') id: string,
    @Body() body: UpdateLlmModelRequest,
  ): Promise<LlmModelEntry> {
    log.info({ id }, 'llm-hub update model')
    return this.wrap(() => this.hub.updateModel(id, body))
  }

  @Post('models/:id/activate')
  async activateModel(@Param('id') id: string): Promise<LlmModelEntry> {
    log.info({ id }, 'llm-hub activate model')
    return this.wrap(() => this.hub.activateModel(id))
  }

  @Delete('models/:id')
  async removeModel(@Param('id') id: string): Promise<{ ok: true }> {
    log.info({ id }, 'llm-hub remove model')
    return this.wrap(async () => {
      await this.hub.removeModel(id)
      return { ok: true as const }
    })
  }

  /** 单模型 mini-chat 探活（不落库；失败自动禁用） */
  @Post('models/:id/probe-chat')
  async probeModelChat(@Param('id') id: string): Promise<LlmProbeChatResult> {
    log.info({ id }, 'llm-hub probe-chat model')
    return this.wrap(() => this.hub.probeModelChat(id))
  }

  /** 批量探活全部模型（启动 / 定时 / 手动） */
  @Post('models/probe-chat')
  async probeAllModelsChat(): Promise<LlmProbeChatBatchResult> {
    log.info('llm-hub probe-chat all models')
    return this.wrap(() => this.hub.probeAllModelsChat())
  }

  @Post('providers/:id/models/remote')
  async probeProviderModels(@Param('id') id: string) {
    return this.wrap(() => this.hub.probeProviderModels(id))
  }

  @Post('providers/:id/health')
  async probeProviderHealth(@Param('id') id: string) {
    return this.wrap(() => this.hub.probeProviderHealthCheck(id))
  }

  @Post('probe')
  async probeConnection(
    @Body()
    body: {
      baseUrl: string
      apiKey?: string
      authStrategy?: import('@desktop/shared-types').LlmAuthStrategy
      wireFormat?: import('@desktop/shared-types').LlmWireFormat
    },
  ) {
    return this.wrap(() => this.hub.probeConnection(body))
  }

  private async wrap<T>(fn: () => T | Promise<T>): Promise<T> {
    try {
      return await fn()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      log.error({ err: msg }, 'llm-hub request failed')
      throw new HttpException(msg, 400)
    }
  }
}
