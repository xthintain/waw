import { Body, Controller, Get, HttpException, Inject, Put } from '@nestjs/common'
import type { UpdateWorkspaceSettingsRequest, WorkspaceSettings } from '@desktop/shared-types'
import { WorkspaceSettingsService } from '@desktop/settings/workspace-settings.service'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('settings.controller', 'sys', 'basic')

@Controller('settings')
export class SettingsController {
  constructor(
    @Inject(WorkspaceSettingsService) private readonly settings: WorkspaceSettingsService,
  ) {}

  @Get()
  async get(): Promise<WorkspaceSettings> {
    log.debug({ event: 'settings.get.start' }, 'get settings start')
    return this.wrap(() => this.settings.get())
  }

  @Put()
  async update(@Body() body: UpdateWorkspaceSettingsRequest): Promise<WorkspaceSettings> {
    log.debug({ event: 'settings.update.start' }, 'update settings start')
    return this.wrap(() => this.settings.update(body ?? {}))
  }

  private async wrap<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      log.warn({ err: msg, event: 'settings.failed' }, 'settings operation failed')
      throw new HttpException(msg, 400)
    }
  }
}
