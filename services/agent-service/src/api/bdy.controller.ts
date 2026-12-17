// 工程树 HTTP API：/api/tree/* → BdyCoreService（本地节点 + 网盘约定路径/凭据等待）。
// 回溯的 saga 与 fs 在 business/bdy/bdy-restore.service.ts，本层只做入参/鉴权/转发。
import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Inject,
  Post,
  Req,
} from '@nestjs/common'
import type { FastifyRequest } from 'fastify'
import { BdyCoreService } from '../business/bdy/bdy-core.service'
import {
  BdyRestoreBusyError,
  BdyRestoreService,
  rootId,
  shortId,
} from '../business/bdy/bdy-restore.service'
import { BdyRootAccessError, resolveAuthorizedBdyRoot } from '../business/bdy/bdy-root-access'
import { WorkspaceProjectsStore } from '../business/workspaces/workspace-projects.store'
import { WorkspaceSettingsService } from '../business/settings/workspace-settings.service'
import { layerLogger } from '../shared/logger'

const log = layerLogger('bdy-controller', 'remote', 'basic')

function requestIdOf(req: FastifyRequest): string {
  return String(req.headers['x-request-id'] ?? req.id ?? '')
}

@Controller('tree')
export class BdyController {
  constructor(
    @Inject(BdyCoreService) private readonly core: BdyCoreService,
    @Inject(BdyRestoreService) private readonly restore: BdyRestoreService,
    @Inject(WorkspaceProjectsStore) private readonly projects: WorkspaceProjectsStore,
    @Inject(WorkspaceSettingsService) private readonly settings: WorkspaceSettingsService,
  ) {}

  private async rpc(method: string, body: unknown, requestId?: string): Promise<unknown> {
    try {
      log.info({ event: 'tree.rpc.start', method, requestId }, 'tree rpc')
      const resp = await this.core.call(method, body ?? {}, { requestId })
      if (!resp.ok) {
        log.warn({ event: 'tree.rpc.fail', method, requestId }, resp.error || method)
        throw new BadRequestException(resp.error || `bdy-core ${method} failed`)
      }
      log.info({ event: 'tree.rpc.done', method, requestId }, 'tree rpc done')
      return resp.result
    } catch (e) {
      if (e instanceof BadRequestException) throw e
      const msg = e instanceof Error ? e.message : String(e)
      log.error({ event: 'tree.rpc.error', method, requestId }, msg)
      throw new BadRequestException(msg)
    }
  }

  /** 客户端提供的 root 必须是认证用户已授权工作区内的 canonical 路径。 */
  private async authorizeRoot(req: FastifyRequest, rawRoot: unknown): Promise<string> {
    try {
      return await resolveAuthorizedBdyRoot({
        userId: req.user?.sub,
        rawRoot,
        projects: this.projects,
        settings: this.settings,
      })
    } catch (e) {
      if (e instanceof BdyRootAccessError) {
        if (e.kind === 'forbidden') throw new ForbiddenException(e.message)
        throw new BadRequestException(e.message)
      }
      throw e
    }
  }

  private async authorizeOptionalRoot(
    req: FastifyRequest,
    rawRoot: unknown,
  ): Promise<string | undefined> {
    if (rawRoot === undefined || rawRoot === null) return undefined
    if (typeof rawRoot === 'string' && !rawRoot.trim()) return undefined
    return this.authorizeRoot(req, rawRoot)
  }

  private assertNotRestoring(root: string): void {
    try {
      this.restore.assertNotRestoring(root)
    } catch (e) {
      if (e instanceof BdyRestoreBusyError) throw new BadRequestException(e.message)
      throw e
    }
  }

  @Post('init')
  async init(
    @Req() req: FastifyRequest,
    @Body() body: { root: string; remoteRoot?: string },
  ): Promise<unknown> {
    const requestId = requestIdOf(req)
    const root = await this.authorizeRoot(req, body?.root)
    const rpcBody = { ...(body ?? {}), root }
    const result = (await this.rpc('tree.init', rpcBody, requestId)) as {
      origin?: string
      imported?: number
      backupOnce?: boolean
    }
    log.info(
      {
        event: 'tree.init.done',
        requestId,
        rootId: rootId(root),
        origin: result?.origin,
        imported: result?.imported ?? 0,
        backupOnce: Boolean(result?.backupOnce),
      },
      'engineering tree mounted',
    )
    return result
  }

  @Post('status')
  async status(@Req() req: FastifyRequest, @Body() body: { root: string }): Promise<unknown> {
    const root = await this.authorizeRoot(req, body?.root)
    return this.rpc('tree.status', { ...(body ?? {}), root }, requestIdOf(req))
  }

  @Post('add')
  async add(
    @Req() req: FastifyRequest,
    @Body() body: { root: string; paths?: string[] },
  ): Promise<unknown> {
    const root = await this.authorizeRoot(req, body?.root)
    this.assertNotRestoring(root)
    return this.rpc('tree.add', { ...(body ?? {}), root }, requestIdOf(req))
  }

  @Post('snapshot')
  async snapshot(
    @Req() req: FastifyRequest,
    @Body()
    body: {
      root: string
      message: string
      archive?: boolean
      sessionId?: string
      parentId?: string
    },
  ): Promise<unknown> {
    const root = await this.authorizeRoot(req, body?.root)
    this.assertNotRestoring(root)
    const requestId = requestIdOf(req)
    const rid = rootId(root)
    const started = Date.now()
    log.info(
      {
        event: 'tree.snapshot.local.start',
        requestId,
        rootId: rid,
        hasSession: Boolean(body.sessionId),
      },
      'tree local snapshot start',
    )
    const userId = req.user!.sub
    const conversation = await this.restore.loadConversation(userId, body.sessionId)
    log.info(
      {
        event: 'tree.snapshot.conversation.ready',
        requestId,
        rootId: rid,
        hasConversation: Boolean(conversation),
      },
      'tree snapshot conversation ready',
    )
    const result = (await this.rpc(
      'tree.snapshot',
      {
        root,
        message: body.message,
        archive: body.archive,
        parentId: body.parentId,
        conversation,
      },
      requestId,
    )) as { commitId?: string; sync?: { state?: string; pending?: number } }
    log.info(
      {
        event: 'tree.snapshot.local.done',
        requestId,
        rootId: rid,
        commitId: shortId(result.commitId),
        syncState: result.sync?.state,
        pending: result.sync?.pending,
        ms: Date.now() - started,
      },
      'tree local snapshot done',
    )
    return result
  }

  @Post('list')
  async list(@Req() req: FastifyRequest, @Body() body: { root: string }): Promise<unknown> {
    const root = await this.authorizeRoot(req, body?.root)
    return this.rpc('tree.list', { ...(body ?? {}), root }, requestIdOf(req))
  }

  @Post('switch')
  async switchTo(
    @Req() req: FastifyRequest,
    @Body() body: { root: string; commitId: string; sessionId?: string },
  ): Promise<unknown> {
    const requestId = requestIdOf(req)
    const root = await this.authorizeRoot(req, body?.root)
    try {
      return await this.restore.switchTo({
        root,
        commitId: body.commitId,
        sessionId: body.sessionId,
        userId: req.user!.sub,
        requestId,
        rpc: (method, rpcBody, rid) => this.rpc(method, rpcBody, rid),
      })
    } catch (e) {
      if (e instanceof BdyRestoreBusyError) throw new BadRequestException(e.message)
      throw e
    }
  }

  @Post('checkout')
  async checkout(@Req() req: FastifyRequest, @Body() body: { root: string }): Promise<unknown> {
    const root = await this.authorizeRoot(req, body?.root)
    return this.rpc('tree.checkout', { ...(body ?? {}), root }, requestIdOf(req))
  }

  @Post('timeline-status')
  async timelineStatus(
    @Req() req: FastifyRequest,
    @Body() body: { root: string },
  ): Promise<unknown> {
    const root = await this.authorizeRoot(req, body?.root)
    return this.rpc('timeline.status', { ...(body ?? {}), root }, requestIdOf(req))
  }

  @Post('netdisk/status')
  async netdiskStatus(
    @Req() req: FastifyRequest,
    @Body() body: { root: string },
  ): Promise<unknown> {
    const root = await this.authorizeRoot(req, body?.root)
    return this.rpc('netdisk.status', { ...(body ?? {}), root }, requestIdOf(req))
  }

  @Post('netdisk/audit')
  async netdiskAudit(
    @Req() req: FastifyRequest,
    @Body() body: { root: string; commitId: string },
  ): Promise<unknown> {
    const root = await this.authorizeRoot(req, body?.root)
    return this.rpc('netdisk.audit', { ...(body ?? {}), root }, requestIdOf(req))
  }

  @Post('netdisk/auth/begin')
  async netdiskAuthBegin(@Req() req: FastifyRequest): Promise<unknown> {
    return this.rpc('netdisk.auth.begin', {}, requestIdOf(req))
  }

  @Post('netdisk/auth/poll')
  async netdiskAuthPoll(
    @Req() req: FastifyRequest,
    @Body() body: { deviceCode: string; root?: string },
  ): Promise<unknown> {
    const root = await this.authorizeOptionalRoot(req, body?.root)
    return this.rpc(
      'netdisk.auth.poll',
      root === undefined ? body : { ...(body ?? {}), root },
      requestIdOf(req),
    )
  }

  @Post('netdisk/auth/import')
  async netdiskAuthImport(
    @Req() req: FastifyRequest,
    @Body() body: { accessToken: string; refreshToken?: string; expiresIn?: number; root?: string },
  ): Promise<unknown> {
    const root = await this.authorizeOptionalRoot(req, body?.root)
    return this.rpc(
      'netdisk.auth.import',
      root === undefined ? body : { ...(body ?? {}), root },
      requestIdOf(req),
    )
  }

  @Post('netdisk/sync')
  async netdiskSync(@Req() req: FastifyRequest, @Body() body: { root: string }): Promise<unknown> {
    const root = await this.authorizeRoot(req, body?.root)
    this.assertNotRestoring(root)
    return this.rpc('netdisk.sync.flush', { ...(body ?? {}), root }, requestIdOf(req))
  }
}
