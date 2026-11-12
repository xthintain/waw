// 工程树 HTTP API：/api/tree/* → BdyCoreService（本地节点 + 网盘约定路径/凭据等待）。
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { BadRequestException, Body, Controller, Inject, Post, Req } from '@nestjs/common'
import type { FastifyRequest } from 'fastify'
import { BdyCoreService } from '@desktop/bdy/bdy-core.service'
import type { ConversationMemory, MemorySnapshot } from '@desktop/session/conversation-memory'
import type { PrismaConversationMemory } from '@desktop/session/prisma-conversation-memory'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('bdy-controller', 'remote', 'basic')
const RESTORE_SAGA_FILE = 'agent-restore-saga.json'

type RestoreSagaPhase = 'prepared' | 'conversation_committed' | 'native_committed'

interface RestoreSaga {
  version: 1
  phase: RestoreSagaPhase
  txId: string
  commitId: string
  sessionId?: string
  userId: string
  previousConversation?: MemorySnapshot
}

function requestIdOf(req: FastifyRequest): string {
  return String(req.headers['x-request-id'] ?? req.id ?? '')
}

function normalizedRoot(root: string): string {
  return root.trim()
}

function rootId(root: string): string {
  return createHash('sha256').update(normalizedRoot(root)).digest('hex').slice(0, 12)
}

function shortId(value: string | undefined): string | undefined {
  return value ? value.replace(/^sha256:/, '').slice(0, 12) : undefined
}

function sagaPath(root: string): string {
  return join(normalizedRoot(root), '.bdynd', RESTORE_SAGA_FILE)
}

@Controller('tree')
export class BdyController {
  /** 同一项目根的文件/对话回溯必须从 switch 到 memory 导入整体串行。 */
  private readonly restoringRoots = new Set<string>()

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

  private assertNotRestoring(root: string): void {
    if (this.restoringRoots.has(normalizedRoot(root))) {
      throw new BadRequestException('工程树正在回溯项目与对话，请等待恢复完成后再操作')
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

  private async readSaga(root: string): Promise<RestoreSaga | undefined> {
    try {
      const raw = JSON.parse(await fs.readFile(sagaPath(root), 'utf8')) as unknown
      if (!raw || typeof raw !== 'object') return undefined
      const saga = raw as RestoreSaga
      if (
        saga.version !== 1 ||
        (saga.phase !== 'prepared' &&
          saga.phase !== 'conversation_committed' &&
          saga.phase !== 'native_committed') ||
        !saga.txId ||
        !saga.commitId ||
        !saga.userId
      ) {
        throw new Error('invalid restore saga')
      }
      return saga
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
  }

  private async writeSaga(root: string, saga: RestoreSaga): Promise<void> {
    const path = sagaPath(root)
    await fs.mkdir(join(normalizedRoot(root), '.bdynd'), { recursive: true })
    const tmp = `${path}.tmp`
    await fs.writeFile(tmp, `${JSON.stringify(saga)}\n`, { mode: 0o600 })
    await fs.rename(tmp, path)
  }

  private async removeSaga(root: string): Promise<void> {
    try {
      await fs.unlink(sagaPath(root))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }

  // Resolve any journal left by a process interruption before accepting a new
  // restore. Native reports its durable phase before resolving it. If files had
  // committed, target conversation is already durable and only cleanup is due;
  // otherwise restore the old conversation before native rolls files back.
  private async recoverInterruptedSaga(root: string, requestId: string): Promise<void> {
    const saga = await this.readSaga(root)
    const native = (await this.rpc('tree.restore.recover', { root }, requestId)) as {
      phase?: string
    }
    if (!saga) return
    if (saga.phase === 'native_committed' || native.phase === 'committed') {
      await this.removeSaga(root)
      log.warn(
        { event: 'tree.restore.saga.finalized_after_restart', rootId: rootId(root), requestId },
        'finalized committed restore saga after restart',
      )
      return
    }
    if (saga.sessionId && saga.previousConversation) {
      await this.memory.importMemorySnapshot(saga.sessionId, saga.userId, saga.previousConversation)
    }
    await this.removeSaga(root)
    log.warn(
      { event: 'tree.restore.saga.rolled_back_after_restart', rootId: rootId(root), requestId },
      'rolled back interrupted restore saga after restart',
    )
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
    const conversation = await this.loadConversation(userId, body.sessionId)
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
    const root = normalizedRoot(body.root)
    if (this.restoringRoots.has(root)) {
      throw new BadRequestException('工程树正在回溯项目与对话，请等待恢复完成后再操作')
    }
    this.restoringRoots.add(root)
    const requestId = requestIdOf(req)
    let txId: string | undefined
    let previousConversation: MemorySnapshot | undefined
    let conversationCommitted = false
    let sagaWritten = false
    let nativeCommitted = false
    try {
      await this.recoverInterruptedSaga(root, requestId)
      log.info(
        {
          event: 'tree.restore.lock.acquired',
          rootId: rootId(root),
          requestId,
          commitId: shortId(body.commitId),
        },
        'tree restore lock acquired',
      )
      const userId = req.user!.sub
      previousConversation = await this.loadConversation(userId, body.sessionId)
      const prepared = (await this.rpc(
        'tree.restore.prepare',
        { root: body.root, commitId: body.commitId },
        requestId,
      )) as { txId: string; commitId: string; conversation?: MemorySnapshot }
      txId = prepared.txId
      await this.writeSaga(root, {
        version: 1,
        phase: 'prepared',
        txId,
        commitId: body.commitId,
        sessionId: body.sessionId,
        userId,
        previousConversation,
      })
      sagaWritten = true
      if (body.sessionId) {
        const conversation: MemorySnapshot = prepared.conversation ?? {
          llmMessages: [],
          uiMessages: [],
          checkpoint: null,
        }
        log.info(
          {
            event: 'tree.restore.conversation.start',
            rootId: rootId(root),
            requestId,
            hasSession: true,
            empty: !prepared.conversation,
          },
          'tree restore conversation start',
        )
        await this.memory.importMemorySnapshot(body.sessionId, userId, conversation)
        conversationCommitted = true
        await this.writeSaga(root, {
          version: 1,
          phase: 'conversation_committed',
          txId,
          commitId: body.commitId,
          sessionId: body.sessionId,
          userId,
          previousConversation,
        })
        log.info(
          {
            event: 'tree.restore.conversation.done',
            rootId: rootId(root),
            requestId,
            hasSession: true,
          },
          'tree restore conversation done',
        )
      }
      log.info(
        {
          event: 'tree.restore.files.commit.start',
          rootId: rootId(root),
          requestId,
          commitId: shortId(body.commitId),
        },
        'tree restore files commit start',
      )
      // commit owns the native transaction from this point: it either marks
      // durable committed state or rolls files back itself.
      txId = undefined
      const result = await this.rpc(
        'tree.restore.commit',
        { root: body.root, txId: prepared.txId },
        requestId,
      )
      nativeCommitted = true
      await this.writeSaga(root, {
        version: 1,
        phase: 'native_committed',
        txId: prepared.txId,
        commitId: body.commitId,
        sessionId: body.sessionId,
        userId,
        previousConversation,
      })
      // Native journal is committed and target conversation is durable. Remove
      // both journals only after the two sides have acknowledged success.
      await this.rpc('tree.restore.recover', { root: body.root }, requestId)
      await this.removeSaga(root)
      sagaWritten = false
      log.info(
        {
          event: 'tree.restore.done',
          rootId: rootId(root),
          requestId,
          commitId: shortId(body.commitId),
        },
        'tree restore done',
      )
      return result
    } catch (error) {
      if (txId) {
        try {
          await this.rpc('tree.restore.abort', { root: body.root, txId }, requestId)
        } catch (abortError) {
          log.error(
            {
              event: 'tree.restore.abort.failed',
              rootId: rootId(root),
              requestId,
              err: abortError instanceof Error ? abortError.message : String(abortError),
            },
            'tree restore abort failed',
          )
        }
      }
      // A cleanup failure after native commit must retain the target
      // conversation and durable saga; rolling back only one side would split
      // files from the conversation again.
      if (!nativeCommitted && conversationCommitted && body.sessionId && previousConversation) {
        try {
          await this.memory.importMemorySnapshot(
            body.sessionId,
            req.user!.sub,
            previousConversation,
          )
          log.warn(
            { event: 'tree.restore.conversation.rollback', rootId: rootId(root), requestId },
            'tree restore conversation rolled back',
          )
        } catch (rollbackError) {
          log.error(
            {
              event: 'tree.restore.conversation.rollback.failed',
              rootId: rootId(root),
              requestId,
              err: rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
            },
            'tree restore conversation rollback failed',
          )
        }
      }
      if (sagaWritten && !nativeCommitted) {
        try {
          await this.removeSaga(root)
        } catch (sagaError) {
          log.error(
            {
              event: 'tree.restore.saga.remove.failed',
              rootId: rootId(root),
              requestId,
              err: sagaError instanceof Error ? sagaError.message : String(sagaError),
            },
            'tree restore saga remove failed',
          )
        }
      }
      throw error
    } finally {
      this.restoringRoots.delete(root)
      log.info(
        { event: 'tree.restore.lock.released', rootId: rootId(root), requestId },
        'tree restore lock released',
      )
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
