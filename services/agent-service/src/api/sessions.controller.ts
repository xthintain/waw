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
import { WorkspaceProjectsStore } from '../business/workspaces/workspace-projects.store'
import { bootstrapDefaultWorkspace } from '../business/workspaces/bootstrap-default-workspace'
import { multiWorkspaceEnabled } from '../business/workspaces/resolve-execution-roots'
import { WorkspaceSettingsService } from '../business/settings/workspace-settings.service'
import { AgentGateway } from './agent.gateway'

@Controller('sessions')
export class SessionsController {
  constructor(
    @Inject('SessionStore') private readonly sessions: SessionStore,
    @Inject('ConversationMemory') private readonly memory: ConversationMemory,
    @Inject(WorkspaceProjectsStore) private readonly projects: WorkspaceProjectsStore,
    @Inject(WorkspaceSettingsService) private readonly settings: WorkspaceSettingsService,
    @Inject(AgentGateway) private readonly agentGateway: AgentGateway,
  ) {}

  private async ensureWorkspaceBootstrap(userId: string): Promise<void> {
    if (!multiWorkspaceEnabled()) return
    const cur = await this.settings.get()
    await bootstrapDefaultWorkspace({
      userId,
      defaultRoot: cur.workspaceRoot,
      projects: this.projects,
      sessions: this.sessions,
    })
  }

  @Get()
  async list(
    @Req() req: FastifyRequest,
    @Query('includeArchived') includeArchived?: string,
  ): Promise<Session[]> {
    const userId = req.user!.sub
    // 与 /workspaces 列表一致：先挂靠孤儿会话，避免与前端并行请求竞态
    await this.ensureWorkspaceBootstrap(userId)
    const include = includeArchived === '1' || includeArchived === 'true'
    const rows = await this.sessions.list(userId, { includeArchived: include })
    return rows.map(toSession)
  }

  /** 当前用户所有活跃 run 的 sessionId（意外中断时前端据此对齐运行态，不轮询对话） */
  @Get('running')
  async running(@Req() req: FastifyRequest): Promise<{ sessionIds: string[] }> {
    const userId = req.user!.sub
    return { sessionIds: this.agentGateway.listActiveRunSessions(userId) }
  }

  @Post()
  async create(@Req() req: FastifyRequest, @Body() body: { title?: string }): Promise<Session> {
    const userId = req.user!.sub
    const title =
      typeof body?.title === 'string' && body.title.trim()
        ? body.title.trim().slice(0, 80)
        : '新会话'
    let workspaceId: string | undefined
    if (multiWorkspaceEnabled()) {
      await this.ensureWorkspaceBootstrap(userId)
      const projects = await this.projects.list(userId)
      workspaceId = projects.find((p) => !p.archived)?.id
    }
    return toSession(
      await this.sessions.create(userId, title, workspaceId ? { workspaceId } : undefined),
    )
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
    remoteTargetId: rec.remoteTargetId,
    workspaceId: rec.workspaceId,
  }
}
