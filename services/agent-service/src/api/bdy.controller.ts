// 工程树 HTTP API：/api/tree/* → BdyCoreService（本地节点 + 网盘约定路径/凭据等待）。
// 回溯的 saga 与 fs 在 business/bdy/bdy-restore.service.ts，本层只做入参/鉴权/转发。
import { BadRequestException, Body, Controller, Inject, Post, Req } from '@nestjs/common'
import type { FastifyRequest } from 'fastify'
import { BdyCoreService } from '../business/bdy/bdy-core.service'
import {
  BdyRestoreBusyError,
  BdyRestoreService,
  rootId,
  shortId,
} from '../business/bdy/bdy-restore.service'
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
    const result = (await this.rpc('tree.init', body, requestId)) as {
      origin?: string
      imported?: number
      backupOnce?: boolean
    }
    log.info(
      {
        event: 'tree.init.done',
        requestId,
        rootId: rootId(body.root),
        origin: result?.origin,
        imported: result?.imported ?? 0,
        backupOnce: Boolean(result?.backupOnce),
      },
      'engineering tree mounted',
    )
    return result
  }

  @Post('status')
  status(@Req() req: FastifyRequest, @Body() body: { root: string }): Promise<unknown> {
    return this.rpc('tree.status', body, requestIdOf(req))
  }

  @Post('add')
  add(
    @Req() req: FastifyRequest,
    @Body() body: { root: string; paths?: string[] },
  ): Promise<unknown> {
    this.assertNotRestoring(body.root)
    return this.rpc('tree.add', body, requestIdOf(req))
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
    this.assertNotRestoring(body.root)
    const requestId = requestIdOf(req)
    const rid = rootId(body.root)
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
        root: body.root,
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
  list(@Req() req: FastifyRequest, @Body() body: { root: string }): Promise<unknown> {
    return this.rpc('tree.list', body, requestIdOf(req))
  }

  @Post('switch')
  async switchTo(
    @Req() req: FastifyRequest,
    @Body() body: { root: string; commitId: string; sessionId?: string },
  ): Promise<unknown> {
    const requestId = requestIdOf(req)
    try {
      return await this.restore.switchTo({
        root: body.root,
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
  checkout(@Req() req: FastifyRequest, @Body() body: { root: string }): Promise<unknown> {
    return this.rpc('tree.checkout', body, requestIdOf(req))
  }

  @Post('timeline-status')
  timelineStatus(@Req() req: FastifyRequest, @Body() body: { root: string }): Promise<unknown> {
    return this.rpc('timeline.status', body, requestIdOf(req))
  }

  @Post('netdisk/status')
  netdiskStatus(@Req() req: FastifyRequest, @Body() body: { root: string }): Promise<unknown> {
    return this.rpc('netdisk.status', body, requestIdOf(req))
  }

  @Post('netdisk/audit')
  netdiskAudit(
    @Req() req: FastifyRequest,
    @Body() body: { root: string; commitId: string },
  ): Promise<unknown> {
    return this.rpc('netdisk.audit', body, requestIdOf(req))
  }

  @Post('netdisk/auth/begin')
  netdiskAuthBegin(@Req() req: FastifyRequest): Promise<unknown> {
    return this.rpc('netdisk.auth.begin', {}, requestIdOf(req))
  }

  @Post('netdisk/auth/poll')
  netdiskAuthPoll(
    @Req() req: FastifyRequest,
    @Body() body: { deviceCode: string; root?: string },
  ): Promise<unknown> {
    return this.rpc('netdisk.auth.poll', body, requestIdOf(req))
  }

  @Post('netdisk/auth/import')
  netdiskAuthImport(
    @Req() req: FastifyRequest,
    @Body() body: { accessToken: string; refreshToken?: string; expiresIn?: number; root?: string },
  ): Promise<unknown> {
    return this.rpc('netdisk.auth.import', body, requestIdOf(req))
  }

  @Post('netdisk/sync')
  netdiskSync(@Req() req: FastifyRequest, @Body() body: { root: string }): Promise<unknown> {
    this.assertNotRestoring(body.root)
    return this.rpc('netdisk.sync.flush', body, requestIdOf(req))
  }
}
