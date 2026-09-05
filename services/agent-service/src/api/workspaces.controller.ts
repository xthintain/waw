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
import { createHash } from 'node:crypto'
import { promises as fsp } from 'node:fs'
import { isAbsolute, normalize, resolve, sep } from 'node:path'
import { WorkspaceProjectsStore } from '../business/workspaces/workspace-projects.store'
import { initializeWorkspaceGit } from '../business/workspaces/workspace-git-init'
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
        .map((d) => ({ path: resolve(p, d.name), name: d.name }))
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

  /** 在已有父目录中创建单层工作区根；禁止路径穿越、递归创建和覆盖。 */
  @Post('directories')
  async createDirectory(
    @Body() body: CreateWorkspaceDirectoryRequest,
  ): Promise<CreateWorkspaceDirectoryResult> {
    const parentPath = typeof body?.parentPath === 'string' ? body.parentPath.trim() : ''
    const name = typeof body?.name === 'string' ? body.name.trim() : ''
    if (!parentPath || !isAbsolute(parentPath)) {
      throw new BadRequestException('parentPath must be an absolute directory')
    }
    if (!isSingleDirectoryName(name)) {
      throw new BadRequestException('name must be a single directory name')
    }

    const parent = normalize(resolve(parentPath))
    try {
      const stat = await fsp.stat(parent)
      if (!stat.isDirectory()) {
        throw new BadRequestException('parentPath is not a directory')
      }
      const path = resolve(parent, name)
      if (!isDirectChildPath(parent, path)) {
        throw new BadRequestException('invalid directory path')
      }
      await fsp.mkdir(path)
      try {
        await initializeWorkspaceGit(path)
      } catch (err) {
        await fsp.rm(path, { recursive: true, force: true }).catch(() => undefined)
        throw new BadRequestException(
          `failed to initialize Git repository: ${err instanceof Error ? err.message : String(err)}`,
        )
      }
      log.info(
        {
          parentId: rootLogId(parent),
          rootId: rootLogId(path),
          event: 'workspace.directory.created',
        },
        'workspace directory created with Git initialized',
      )
      return { path }
    } catch (err) {
      if (err instanceof BadRequestException) throw err
      throw new BadRequestException(err instanceof Error ? err.message : String(err))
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

function rootLogId(root: string): string {
  return createHash('sha256').update(root).digest('hex').slice(0, 12)
}

function isSingleDirectoryName(name: string): boolean {
  return Boolean(name) && name !== '.' && name !== '..' && !/[\\/]/.test(name)
}

function isDirectChildPath(parent: string, child: string): boolean {
  if (parent === sep) return child !== parent && child.startsWith(sep)
  return child.startsWith(parent + sep)
}

function dirnameOrNull(p: string): string | null {
  if (p === '/' || p === sep) return null
  const parent = p.split(sep).filter(Boolean).slice(0, -1).join(sep)
  return parent ? sep + parent : '/'
}
