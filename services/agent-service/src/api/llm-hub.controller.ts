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
  LlmProviderEntry,
  LlmProviderPresetDto,
  UpdateLlmModelRequest,
  UpdateLlmProviderRequest,
} from '@waw/shared-types'
import { LlmHubService } from '../business/llm-hub/llm-hub.service'

@Controller('llm-hub')
export class LlmHubController {
  constructor(@Inject(LlmHubService) private readonly hub: LlmHubService) {}

  @Get('presets')
  listPresets(): LlmProviderPresetDto[] {
    return this.hub.listPresets()
  }

  @Get()
  async snapshot(): Promise<LlmHubSnapshot> {
    return this.wrap(() => this.hub.snapshot())
  }

  @Post('from-preset')
  async installFromPreset(
    @Body() body: InstallLlmFromPresetRequest,
  ): Promise<InstallLlmFromPresetResult> {
    return this.wrap(() => this.hub.installFromPreset(body))
  }

  @Post('providers')
  async installProvider(@Body() body: InstallLlmProviderRequest): Promise<LlmProviderEntry> {
    return this.wrap(() => this.hub.installCustom(body))
  }

  @Put('providers/:id')
  async updateProvider(
    @Param('id') id: string,
    @Body() body: UpdateLlmProviderRequest,
  ): Promise<LlmProviderEntry> {
    return this.wrap(() => this.hub.updateProvider(id, body))
  }

  @Delete('providers/:id')
  async removeProvider(@Param('id') id: string): Promise<{ ok: true }> {
    return this.wrap(async () => {
      await this.hub.removeProvider(id)
      return { ok: true as const }
    })
  }

  @Post('models')
  async addModel(@Body() body: AddLlmModelRequest): Promise<LlmModelEntry> {
    return this.wrap(() => this.hub.addModel(body))
  }

  @Put('models/:id')
  async updateModel(
    @Param('id') id: string,
    @Body() body: UpdateLlmModelRequest,
  ): Promise<LlmModelEntry> {
    return this.wrap(() => this.hub.updateModel(id, body))
  }

  @Post('models/:id/activate')
  async activateModel(@Param('id') id: string): Promise<LlmModelEntry> {
    return this.wrap(() => this.hub.activateModel(id))
  }

  @Delete('models/:id')
  async removeModel(@Param('id') id: string): Promise<{ ok: true }> {
    return this.wrap(async () => {
      await this.hub.removeModel(id)
      return { ok: true as const }
    })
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
      authStrategy?: import('@waw/shared-types').LlmAuthStrategy
      wireFormat?: import('@waw/shared-types').LlmWireFormat
    },
  ) {
    return this.wrap(() => this.hub.probeConnection(body))
  }

  private async wrap<T>(fn: () => T | Promise<T>): Promise<T> {
    try {
      return await fn()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      throw new HttpException(msg, 400)
    }
  }
}
