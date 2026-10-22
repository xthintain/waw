// 远程目标 HTTP API。
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Patch,
  Post,
} from '@nestjs/common'
import type {
  CreateRemoteTargetRequest,
  RemoteTarget,
  RemoteTargetTestResult,
  UpdateRemoteTargetRequest,
} from '@desktop/shared-types'
import { SshRemoteService } from '@desktop/remote/ssh-remote.service'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('remote-targets-controller', 'remote', 'basic')

@Controller('remote-targets')
export class RemoteTargetsController {
  constructor(private readonly remote: SshRemoteService) {}

  @Get()
  list(): Array<RemoteTarget & { status: string; hostname?: string; lastError?: string }> {
    const targets = this.remote.listTargets().map((t) => {
      const st = this.remote.connectionStatus(t.id)
      return { ...t, status: st.status, hostname: st.hostname, lastError: st.lastError }
    })
    log.info({ count: targets.length }, 'remote.targets.list.done')
    return targets
  }

  @Post()
  create(@Body() body: CreateRemoteTargetRequest): RemoteTarget {
    const t = this.remote.createTarget(body)
    log.info({ id: t.id }, 'remote.targets.create.done')
    return t
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() body: UpdateRemoteTargetRequest): RemoteTarget {
    const t = this.remote.updateTarget(id, body)
    if (!t) {
      log.warn({ id }, 'remote.targets.update.failed')
      throw new NotFoundException('remote target not found')
    }
    log.info({ id }, 'remote.targets.update.done')
    return t
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Param('id') id: string): void {
    if (!this.remote.removeTarget(id)) {
      log.warn({ id }, 'remote.targets.remove.failed')
      throw new NotFoundException('remote target not found')
    }
    log.info({ id }, 'remote.targets.remove.done')
  }

  @Post(':id/test')
  async test(@Param('id') id: string): Promise<RemoteTargetTestResult> {
    if (!this.remote.getTarget(id)) {
      log.warn({ id }, 'remote.targets.test.failed')
      throw new NotFoundException('remote target not found')
    }
    try {
      const result = await this.remote.testTarget(id)
      log.info({ id, ok: result.ok, latencyMs: result.latencyMs }, 'remote.targets.test.done')
      return result
    } catch (err) {
      log.error(
        { id, err: err instanceof Error ? err.message : String(err) },
        'remote.targets.test.failed',
      )
      throw err
    }
  }

  @Post(':id/disconnect')
  @HttpCode(204)
  async disconnect(@Param('id') id: string): Promise<void> {
    await this.remote.disconnect(id)
    log.info({ id }, 'remote.targets.disconnect.done')
  }
}
