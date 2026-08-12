import { Body, Controller, Get, HttpException, Inject, Put } from '@nestjs/common'
import type { UpdateWorkspaceSettingsRequest, WorkspaceSettings } from '@waw/shared-types'
import { WorkspaceSettingsService } from '../business/settings/workspace-settings.service'

@Controller('settings')
export class SettingsController {
  constructor(
    @Inject(WorkspaceSettingsService) private readonly settings: WorkspaceSettingsService,
  ) {}

  @Get()
  async get(): Promise<WorkspaceSettings> {
    return this.wrap(() => this.settings.get())
  }

  @Put()
  async update(@Body() body: UpdateWorkspaceSettingsRequest): Promise<WorkspaceSettings> {
    return this.wrap(() => this.settings.update(body ?? {}))
  }

  private async wrap<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      throw new HttpException(msg, 400)
    }
  }
}
