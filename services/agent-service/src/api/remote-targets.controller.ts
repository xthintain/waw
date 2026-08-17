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
} from '@waw/shared-types'
import { SshRemoteService } from '../business/remote/ssh-remote.service'

@Controller('remote-targets')
export class RemoteTargetsController {
  constructor(private readonly remote: SshRemoteService) {}

  @Get()
  list(): Array<RemoteTarget & { status: string; hostname?: string; lastError?: string }> {
    return this.remote.listTargets().map((t) => {
      const st = this.remote.connectionStatus(t.id)
      return { ...t, status: st.status, hostname: st.hostname, lastError: st.lastError }
    })
  }

  @Post()
  create(@Body() body: CreateRemoteTargetRequest): RemoteTarget {
    return this.remote.createTarget(body)
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() body: UpdateRemoteTargetRequest): RemoteTarget {
    const t = this.remote.updateTarget(id, body)
    if (!t) throw new NotFoundException('remote target not found')
    return t
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Param('id') id: string): void {
    if (!this.remote.removeTarget(id)) throw new NotFoundException('remote target not found')
  }

  @Post(':id/test')
  test(@Param('id') id: string): Promise<RemoteTargetTestResult> {
    if (!this.remote.getTarget(id)) throw new NotFoundException('remote target not found')
    return this.remote.testTarget(id)
  }

  @Post(':id/disconnect')
  @HttpCode(204)
  async disconnect(@Param('id') id: string): Promise<void> {
    await this.remote.disconnect(id)
  }
}
