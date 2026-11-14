// 工作区 Project HTTP API。
import {
  BadRequestException,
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
import type {
  BrowseDirectoryResult,
  CreateWorkspaceDirectoryRequest,
  CreateWorkspaceDirectoryResult,
  CreateWorkspaceProjectRequest,
  Session,
  UpdateWorkspaceProjectRequest,
  WorkspaceProject,
} from '@waw/shared-types'
import type { FastifyRequest } from 'fastify'
import { WorkspaceProjectsStore } from '../business/workspaces/workspace-projects.store'
import { WorkspaceFsError, WorkspaceFsService } from '../business/workspaces/workspace-fs.service'
import { bootstrapDefaultWorkspace } from '../business/workspaces/bootstrap-default-workspace'
import { multiWorkspaceEnabled } from '../business/workspaces/resolve-execution-roots'
import { WorkspaceSettingsService } from '../business/settings/workspace-settings.service'
import type { SessionRecord, SessionStore } from '../business/session-store'
import { layerLogger } from '../shared/logger'

const log = layerLogger('workspaces-controller', 'sys', 'basic')

@Controller('workspaces')
export class WorkspacesController {
  constructor(
    @Inject(WorkspaceProjectsStore) private readonly projects: WorkspaceProjectsStore,
    @Inject('SessionStore') private readonly sessions: SessionStore,
    @Inject(WorkspaceSettingsService) private readonly settings: WorkspaceSettingsService,
    @Inject(WorkspaceFsService) private readonly fs: WorkspaceFsService,
  ) {}

  @Get()
  async list(
    @Req() req: FastifyRequest,
    @Query('includeArchived') includeArchived?: string,
  ): Promise<WorkspaceProject[]> {
    const userId = req.user!.sub
    if (multiWorkspaceEnabled()) {
      const cur = await this.settings.get()
      await bootstrapDefaultWorkspace({
        userId,
        defaultRoot: cur.workspaceRoot,
        projects: this.projects,
        sessions: this.sessions,
      })
    }
    const projects = await this.projects.list(userId, {
      includeArchived: includeArchived === '1' || includeArchived === 'true',
    })
    log.debug({ userId, count: projects.length }, 'workspaces list')
    return projects
  }

  /** 目录浏览：只读列出指定路径下的子目录（新建/编辑工作区选绝对路径用）。全盘可浏览。 */
  @Get('browse')
  browse(@Query('path') path?: string): Promise<BrowseDirectoryResult> {
    return this.fs.browse(path)
  }

  /** 在已有父目录中创建单层工作区根；禁止路径穿越、递归创建和覆盖。 */
  @Post('directories')
  async createDirectory(
    @Body() body: CreateWorkspaceDirectoryRequest,
  ): Promise<CreateWorkspaceDirectoryResult> {
    try {
      return await this.fs.createDirectory(body?.parentPath, body?.name)
    } catch (err) {
      if (err instanceof WorkspaceFsError) throw new BadRequestException(err.message)
      throw err
    }
  }

  @Post()
  async create(
    @Req() req: FastifyRequest,
    @Body() body: CreateWorkspaceProjectRequest,
  ): Promise<WorkspaceProject> {
    try {
      return await this.projects.create(req.user!.sub, body)
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err))
    }
  }

  @Get(':id')
  async get(@Req() req: FastifyRequest, @Param('id') id: string): Promise<WorkspaceProject> {
    const p = await this.projects.get(req.user!.sub, id)
    if (!p) throw new NotFoundException('workspace not found')
    return p
  }

  @Patch(':id')
  async update(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
    @Body() body: UpdateWorkspaceProjectRequest,
  ): Promise<WorkspaceProject> {
    try {
      const p = await this.projects.update(req.user!.sub, id, body)
      if (!p) throw new NotFoundException('workspace not found')
      return p
    } catch (err) {
      if (err instanceof NotFoundException) throw err
      throw new BadRequestException(err instanceof Error ? err.message : String(err))
    }
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Req() req: FastifyRequest, @Param('id') id: string): Promise<void> {
    if (!(await this.projects.remove(req.user!.sub, id))) {
      throw new NotFoundException('workspace not found')
    }
    log.debug({ userId: req.user!.sub, id }, 'workspace removed')
  }

  @Post(':id/sessions')
  async createSession(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
    @Body() body?: { title?: string },
  ): Promise<Session> {
    const userId = req.user!.sub
    const p = await this.projects.get(userId, id)
    if (!p || p.archived) throw new NotFoundException('workspace not found')
    const title =
      typeof body?.title === 'string' && body.title.trim()
        ? body.title.trim().slice(0, 80)
        : '新会话'
    const rec = await this.sessions.create(userId, title, { workspaceId: id })
    if (p.remoteTargetId && this.sessions.updateSessionMeta) {
      const updated = await this.sessions.updateSessionMeta(userId, rec.id, {
        remoteTargetId: p.remoteTargetId,
      })
      log.debug({ userId, sessionId: rec.id, workspaceId: id }, 'workspace session created')
      return toSession(updated ?? rec)
    }
    log.debug({ userId, sessionId: rec.id, workspaceId: id }, 'workspace session created')
    return toSession(rec)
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
