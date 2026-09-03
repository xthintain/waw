// 工程树 HTTP API：/api/tree/* → BdyCoreService（本地节点 + 网盘约定路径/凭据等待）。
import { BadRequestException, Body, Controller, Inject, Post, Req } from '@nestjs/common'
import type { FastifyRequest } from 'fastify'
import { BdyCoreService } from '../business/bdy/bdy-core.service'
import type { ConversationMemory, MemorySnapshot } from '../business/conversation-memory'
import type { PrismaConversationMemory } from '../business/session/prisma-conversation-memory'
import { layerLogger } from '../shared/logger'

const log = layerLogger('bdy-controller', 'remote', 'basic')

function requestIdOf(req: FastifyRequest): string {
  return String(req.headers['x-request-id'] ?? req.id ?? '')
}

@Controller('tree')
export class BdyController {
  constructor(
    @Inject(BdyCoreService) private readonly core: BdyCoreService,
    @Inject('ConversationMemory') private readonly memory: ConversationMemory,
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

  private async loadConversation(
    userId: string,
    sessionId?: string,
  ): Promise<MemorySnapshot | undefined> {
    if (!sessionId) return undefined
    const prismaMem = this.memory as PrismaConversationMemory
    if (typeof prismaMem.hydrate === 'function') {
      await prismaMem.hydrate(sessionId, userId)
    }
    return this.memory.exportMemorySnapshot(sessionId, userId)
  }

  @Post('init')
  init(
    @Req() req: FastifyRequest,
    @Body() body: { root: string; remoteRoot?: string },
  ): Promise<unknown> {
    return this.rpc('tree.init', body, requestIdOf(req))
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
    const userId = req.user!.sub
    const conversation = await this.loadConversation(userId, body.sessionId)
    return this.rpc(
      'tree.snapshot',
      {
        root: body.root,
        message: body.message,
        archive: body.archive,
        parentId: body.parentId,
        conversation,
      },
      requestIdOf(req),
    )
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
    const result = (await this.rpc(
      'tree.switch',
      {
        root: body.root,
        commitId: body.commitId,
      },
      requestIdOf(req),
    )) as { commitId: string; conversation?: MemorySnapshot }
    if (body.sessionId && result.conversation) {
      const userId = req.user!.sub
      this.memory.importMemorySnapshot(body.sessionId, userId, result.conversation)
    }
    return result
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
    return this.rpc('netdisk.sync.flush', body, requestIdOf(req))
  }
}
