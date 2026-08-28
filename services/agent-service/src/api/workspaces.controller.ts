// 工作区 Project HTTP API。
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
  BadRequestException,
} from '@nestjs/common'
import type {
  CreateWorkspaceProjectRequest,
  Session,
  UpdateWorkspaceProjectRequest,
  WorkspaceProject,
} from '@waw/shared-types'
import type { FastifyRequest } from 'fastify'
import { promises as fsp } from 'node:fs'
import { isAbsolute, resolve, sep, normalize } from 'node:path'
import type { BrowseDirectoryResult } from '@waw/shared-types'
import { WorkspaceProjectsStore } from '../business/workspaces/workspace-projects.store'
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
  async browse(@Query('path') path?: string): Promise<BrowseDirectoryResult> {
    let p = typeof path === 'string' && path.trim() ? path.trim() : '/'
    if (!isAbsolute(p)) p = '/' + p.replace(/^[\\/]+/, '')
    p = normalize(resolve(p))
    log.debug({ path: p }, 'workspace browse start')
    try {
      const st = await fsp.stat(p)
      if (!st.isDirectory()) {
        return {
          path: p,
          parent: dirnameOrNull(p),
          directories: [],
          ok: false,
          error: 'not a directory',
        }
      }
      const dirents = await fsp.readdir(p, { withFileTypes: true })
      const directories = dirents
        .filter((d) => d.isDirectory())
        .filter((d) => d.name !== '.' && d.name !== '..')
        .map((d) => {
          const child = resolve(p, d.name)
          return { path: child, name: d.name }
        })
        .sort((a, b) => a.name.localeCompare(b.name))
      return { path: p, parent: dirnameOrNull(p), directories, ok: true }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      log.debug({ path: p, err: msg }, 'workspace browse failed')
      return {
        path: p,
        parent: dirnameOrNull(p),
        directories: [],
        ok: false,
        error: msg,
      }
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

function dirnameOrNull(p: string): string | null {
  if (p === '/' || p === sep) return null
  const parent = p.split(sep).filter(Boolean).slice(0, -1).join(sep)
  return parent ? sep + parent : '/'
}
