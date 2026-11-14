// 工程树回溯：跨「文件 / 对话 memory」的 restore saga 与本地 fs 日志。
//
// 三阶段落盘（prepared → conversation_committed → native_committed）保证进程中断后
// 能由 recover 决定补完或回滚。RPC 传输与日志/错误翻译留在 controller，本类只做业务
// 与 fs，并通过注入的 `rpc` 回调调用 bdy-core。
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { Inject, Injectable } from '@nestjs/common'
import type { ConversationMemory, MemorySnapshot } from '../conversation-memory'
import type { PrismaConversationMemory } from '../session/prisma-conversation-memory'
import { layerLogger } from '../../shared/logger'

const log = layerLogger('bdy-restore', 'remote', 'basic')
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

/** bdy-core RPC 端口：controller 提供（负责传输、日志与错误翻译）。 */
export type BdyRestoreRpc = (method: string, body: unknown, requestId?: string) => Promise<unknown>

/** 恢复进行中拒绝并发操作；controller 映射为 400。 */
export class BdyRestoreBusyError extends Error {}

export function normalizedRoot(root: string): string {
  return root.trim()
}

export function rootId(root: string): string {
  return createHash('sha256').update(normalizedRoot(root)).digest('hex').slice(0, 12)
}

export function shortId(value: string | undefined): string | undefined {
  return value ? value.replace(/^sha256:/, '').slice(0, 12) : undefined
}

function sagaPath(root: string): string {
  return join(normalizedRoot(root), '.bdynd', RESTORE_SAGA_FILE)
}

@Injectable()
export class BdyRestoreService {
  /** 同一项目根的文件/对话回溯必须从 switch 到 memory 导入整体串行。 */
  private readonly restoringRoots = new Set<string>()

  constructor(@Inject('ConversationMemory') private readonly memory: ConversationMemory) {}

  /** 供 controller 在恢复期间拒绝其它写操作；controller 负责映射为 400。 */
  assertNotRestoring(root: string): void {
    if (this.restoringRoots.has(normalizedRoot(root))) {
      throw new BdyRestoreBusyError('工程树正在回溯项目与对话，请等待恢复完成后再操作')
    }
  }

  /** snapshot：回溯前把会话 memory 一并写进快照。 */
  async loadConversation(userId: string, sessionId?: string): Promise<MemorySnapshot | undefined> {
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
  private async recoverInterruptedSaga(
    root: string,
    requestId: string,
    rpc: BdyRestoreRpc,
  ): Promise<void> {
    const saga = await this.readSaga(root)
    const native = (await rpc('tree.restore.recover', { root }, requestId)) as {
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

  async switchTo(input: {
    root: string
    commitId: string
    sessionId?: string
    userId: string
    requestId: string
    rpc: BdyRestoreRpc
  }): Promise<unknown> {
    const { root: rawRoot, commitId, sessionId, userId, requestId, rpc } = input
    const root = normalizedRoot(rawRoot)
    if (this.restoringRoots.has(root)) {
      throw new BdyRestoreBusyError('工程树正在回溯项目与对话，请等待恢复完成后再操作')
    }
    this.restoringRoots.add(root)
    let txId: string | undefined
    let previousConversation: MemorySnapshot | undefined
    let conversationCommitted = false
    let sagaWritten = false
    let nativeCommitted = false
    try {
      await this.recoverInterruptedSaga(root, requestId, rpc)
      log.info(
        {
          event: 'tree.restore.lock.acquired',
          rootId: rootId(root),
          requestId,
          commitId: shortId(commitId),
        },
        'tree restore lock acquired',
      )
      previousConversation = await this.loadConversation(userId, sessionId)
      const prepared = (await rpc(
        'tree.restore.prepare',
        { root: rawRoot, commitId },
        requestId,
      )) as { txId: string; commitId: string; conversation?: MemorySnapshot }
      txId = prepared.txId
      await this.writeSaga(root, {
        version: 1,
        phase: 'prepared',
        txId,
        commitId,
        sessionId,
        userId,
        previousConversation,
      })
      sagaWritten = true
      if (sessionId) {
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
        await this.memory.importMemorySnapshot(sessionId, userId, conversation)
        conversationCommitted = true
        await this.writeSaga(root, {
          version: 1,
          phase: 'conversation_committed',
          txId,
          commitId,
          sessionId,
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
          commitId: shortId(commitId),
        },
        'tree restore files commit start',
      )
      // commit owns the native transaction from this point: it either marks
      // durable committed state or rolls files back itself.
      txId = undefined
      const result = await rpc(
        'tree.restore.commit',
        { root: rawRoot, txId: prepared.txId },
        requestId,
      )
      nativeCommitted = true
      await this.writeSaga(root, {
        version: 1,
        phase: 'native_committed',
        txId: prepared.txId,
        commitId,
        sessionId,
        userId,
        previousConversation,
      })
      // Native journal is committed and target conversation is durable. Remove
      // both journals only after the two sides have acknowledged success.
      await rpc('tree.restore.recover', { root: rawRoot }, requestId)
      await this.removeSaga(root)
      sagaWritten = false
      log.info(
        {
          event: 'tree.restore.done',
          rootId: rootId(root),
          requestId,
          commitId: shortId(commitId),
        },
        'tree restore done',
      )
      return result
    } catch (error) {
      if (txId) {
        try {
          await rpc('tree.restore.abort', { root: rawRoot, txId }, requestId)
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
      if (!nativeCommitted && conversationCommitted && sessionId && previousConversation) {
        try {
          await this.memory.importMemorySnapshot(sessionId, userId, previousConversation)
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
}
