// 会话目录 HTTP：列表 / 新建 / 归档 / 删除 / 元数据更新。
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common'
import type { FastifyRequest } from 'fastify'
import type { Session, UpdateSessionRequest } from '@waw/shared-types'
import type { ConversationMemory } from '../business/conversation-memory'
import type { SessionRecord, SessionStore } from '../business/session-store'

@Controller('sessions')
export class SessionsController {
  constructor(
    @Inject('SessionStore') private readonly sessions: SessionStore,
    @Inject('ConversationMemory') private readonly memory: ConversationMemory,
  ) {}

  @Get()
  async list(
    @Req() req: FastifyRequest,
    @Query('includeArchived') includeArchived?: string,
  ): Promise<Session[]> {
    const include = includeArchived === '1' || includeArchived === 'true'
    const rows = await this.sessions.list(req.user!.sub, { includeArchived: include })
    return rows.map(toSession)
  }

  @Post()
  async create(@Req() req: FastifyRequest, @Body() body: { title?: string }): Promise<Session> {
    const title =
      typeof body?.title === 'string' && body.title.trim()
        ? body.title.trim().slice(0, 80)
        : '新会话'
    return toSession(await this.sessions.create(req.user!.sub, title))
  }

  @Patch(':id')
  async updateMeta(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
    @Body() body: UpdateSessionRequest,
  ): Promise<Session> {
    const userId = req.user!.sub
    if (!this.sessions.updateSessionMeta) {
      throw new NotFoundException('session meta update not supported')
    }
    const rec = await this.sessions.updateSessionMeta(userId, id, body)
    if (!rec) throw new NotFoundException('session not found')
    return toSession(rec)
  }

  @Post(':id/archive')
  async archive(@Req() req: FastifyRequest, @Param('id') id: string): Promise<Session> {
    const rec = await this.sessions.archive(req.user!.sub, id)
    if (!rec) {
      throw new NotFoundException('session not found')
    }
    return toSession(rec)
  }

  @Post(':id/unarchive')
  async unarchive(@Req() req: FastifyRequest, @Param('id') id: string): Promise<Session> {
    const rec = await this.sessions.unarchive(req.user!.sub, id)
    if (!rec) {
      throw new NotFoundException('session not found')
    }
    return toSession(rec)
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Req() req: FastifyRequest, @Param('id') id: string): Promise<void> {
    const userId = req.user!.sub
    if (!(await this.sessions.delete(userId, id))) {
      throw new NotFoundException('session not found')
    }
    this.memory.purgeSession(id, userId)
  }

  @Delete()
  async clearActive(@Req() req: FastifyRequest): Promise<{ deleted: string[] }> {
    const userId = req.user!.sub
    const ids = await this.sessions.clearActive(userId)
    for (const id of ids) {
      this.memory.purgeSession(id, userId)
    }
    return { deleted: ids }
  }
}

function toSession(rec: SessionRecord): Session {
  return {
    id: rec.id,
    userId: rec.userId,
    title: rec.title,
    createdAt: rec.createdAt,
    updatedAt: rec.updatedAt,
    archived: rec.archived || undefined,
    activeModelId: rec.activeModelId,
    reasoningEffort: rec.reasoningEffort,
    gitBranch: rec.gitBranch,
    gitRemote: rec.gitRemote,
    boundWorkflowTemplateId: rec.boundWorkflowTemplateId,
  }
}
