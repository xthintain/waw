// The desktop timeline: a project's snapshots, each paired with the
// conversation it was taken from.
//
// This is the layer that joins the three stores — bdy-core's nodes, the
// session JSONL, and the node→session side file — and it is the only place
// allowed to move them. Routes stay thin (parse, call, answer); the restore
// order lives here so its journal is written in one readable sequence.
import { deleteSessionFile, loadSession, newSessionId } from '../../local/history.js'
import {
  getSessionWorkspace,
  localWorkspace,
  setSessionWorkspace,
} from '../../agent/session-workspace.js'
import type { Feed } from '../../feed/types.js'
import { bindingFor, bindNode, bindingsForRoot } from './bdy-bindings.js'
import {
  conversationSessionFile,
  encodeConversation,
  parseConversation,
} from './bdy-conversation.js'
import { resolveTreeRoot } from './bdy-paths.js'
import {
  readBackup,
  readSaga,
  removeBackup,
  removeSaga,
  webSagaPresent,
  writeBackup,
  writeSaga,
  type TuiRestoreSaga,
} from './bdy-saga.js'
import type { BdyNode, BdyService, BdySnapshot, BdyTreeInit } from './bdy-service.js'
import type { SessionFile } from '../../local/history.js'
import { resolve } from 'node:path'

export type TimelineNode = {
  id: string
  parentId?: string
  branch: string
  seq: number
  message: string
  timeMs: number
  kind: 'native' | 'git'
  /** Whether this build can put the files back in place (git nodes cannot). */
  restorable: boolean
  /** The conversation this node owns, when one has been bound to it. */
  sessionId: string | null
}

export type TimelineList = {
  root: string
  nodes: TimelineNode[]
  /** HEAD, i.e. the node whose files the working tree currently matches. */
  checkoutId: string
  /** Cleared once a host has adopted this root; the journal is resolved by then. */
  recovered: 'none' | 'finalized' | 'rolled_back'
}

export type TimelineSnapshotResult = BdySnapshot & { sessionId: string }

export type TimelineRestoreResult = {
  commitId: string
  sessionId: string
  /** The node's blob was written by the web agent; its files restored and a
   * fresh conversation was opened instead of importing that transcript. */
  foreignConversation: boolean
  /** The node had no conversation at all; the opened session is empty. */
  emptyConversation: boolean
}

export type TimelineDeps = {
  configDir: string
  feed: Feed
  service: BdyService
  /** The host's own workspace — the root a session has when it was never
   * bound to a project. Those are adoptable; another project's root is not. */
  defaultRoot: string
}

/** The root is busy: a run or another restore owns it (maps to HTTP 409). */
export class TimelineConflict extends Error {}

/** One restore per root at a time: two would interleave file swaps. */
const restoring = new Set<string>()

function samePath(a: string, b: string): boolean {
  return resolve(a) === resolve(b)
}

function kindOf(node: BdyNode): 'native' | 'git' {
  if (node.kind === 'git_commit') return 'git'
  // Pre-`kind` nodes are legacy native ones; their id prefix is the only
  // marker the old format has.
  if (!node.kind && node.commitId.startsWith('git:')) return 'git'
  return 'native'
}

export class TimelineService {
  constructor(private readonly deps: TimelineDeps) {}

  available(): boolean {
    return this.deps.service.available()
  }

  unavailableReason(): string {
    return this.deps.service.unavailableReason()
  }

  /**
   * Create or resume an engineering tree at a project location.
   *
   * `rootOf` is the same resolver every timeline call uses: it creates a
   * `~/projects/...` folder on demand, canonicalises symlinks and refuses
   * home, the repo and the filesystem root. The mount itself belongs to
   * bdy-core, which may walk Git history for a long time.
   */
  async initProject(location: string): Promise<BdyTreeInit & { root: string }> {
    const root = await this.rootOf(location)
    this.assertUsable(root)
    const result = await this.deps.service.init(root)
    return { ...result, root }
  }

  async list(location: string): Promise<TimelineList> {
    const root = await this.rootOf(location)
    this.assertUsable(root)
    const recovered = await this.recover(root)
    const [nodes, checkoutId, bindings] = await Promise.all([
      this.deps.service.listNodes(root),
      this.deps.service.checkout(root),
      bindingsForRoot(this.deps.configDir, root),
    ])
    return {
      root,
      nodes: nodes
        .filter((node) => kindOf(node) === 'native')
        .map((node) => ({
          id: node.commitId,
          ...(node.parentId ? { parentId: node.parentId } : {}),
          branch: node.branch,
          seq: node.seq,
          message: node.message,
          timeMs: node.timeMs,
          kind: 'native' as const,
          restorable: Boolean(node.manifestOid),
          sessionId: bindings[node.commitId] ?? null,
        })),
      checkoutId,
      recovered,
    }
  }

  async snapshot(input: {
    location: string
    sessionId: string
    message: string
    parentId?: string
  }): Promise<TimelineSnapshotResult> {
    const root = await this.rootOf(input.location)
    this.assertUsable(root)
    const message = input.message.trim().slice(0, 200)
    if (!message) throw new Error('快照信息不能为空')

    const snapshot = await this.deps.feed.sessionSnapshot?.(input.sessionId)
    if (!snapshot) throw new Error('要快照的会话不存在')
    if (snapshot.running) {
      throw new TimelineConflict('这个会话正在运行，等它结束再快照（快照要存一份完整的对话）')
    }
    await this.claimSession(input.sessionId, root, snapshot.workspaceRoot)

    const conversation = encodeConversation({
      sessionId: input.sessionId,
      title: snapshot.title,
      createdAt: snapshot.createdAt,
      workspaceRoot: root,
      messages: snapshot.messages,
      blocks: snapshot.blocks,
    })
    const result = await this.deps.service.snapshot({
      root,
      message,
      // No parent means "the node HEAD points at", which is the last restored
      // or snapshotted node. Passing a stale sidebar selection here would fork
      // the timeline without the user asking for it.
      ...(input.parentId ? { parentId: input.parentId } : {}),
      conversation,
    })
    await bindNode(this.deps.configDir, root, result.commitId, input.sessionId)
    return { ...result, sessionId: input.sessionId }
  }

  async restore(input: {
    location: string
    commitId: string
    projectId?: string
  }): Promise<TimelineRestoreResult> {
    const root = await this.rootOf(input.location)
    this.assertUsable(root)
    if (!input.commitId) throw new Error('缺少要回溯的节点')
    if (restoring.has(root)) throw new TimelineConflict('这个项目正在回溯，请等它完成')
    restoring.add(root)
    try {
      await this.recover(root)
      await this.assertNoLiveRuns(root)

      const commitId = input.commitId
      // The caller's `location` alone was trusted, so a request that named one
      // project could restore (i.e. overwrite the files of) another. Tie both
      // the project id and the node's bound conversation to the resolved root
      // before the working tree is touched.
      await this.assertRestoreTarget(root, input.projectId)
      const boundSession = await bindingFor(this.deps.configDir, root, commitId)
      if (boundSession) this.assertSessionBelongs(boundSession, root)
      const sessionId = boundSession ?? newSessionId()

      // The floor to fall back to: the whole session as it is now, or nothing
      // if this node has never had a conversation file.
      const previous = await loadSession(this.deps.configDir, sessionId)
      await writeBackup(this.deps.configDir, sessionId, previous)

      const prepared = await this.deps.service.restorePrepare(root, commitId)
      let sagaWritten = false
      let conversationCommitted = false
      let nativeCommitted = false
      const baseSaga: TuiRestoreSaga = {
        version: 1,
        phase: 'prepared',
        txId: prepared.txId,
        commitId,
        sessionId,
        previousExisted: Boolean(previous),
      }
      try {
        if (prepared.kind === 'git_commit' || prepared.worktreePath) {
          throw new Error('这个节点来自 Git 历史，桌面时间线只支持本地快照')
        }
        await writeSaga(root, baseSaga)
        sagaWritten = true

        const parsed = parseConversation(prepared.conversation)
        const node = (await this.deps.service.listNodes(root)).find((n) => n.commitId === commitId)
        const file =
          parsed.kind === 'tui'
            ? conversationSessionFile(parsed.conversation, {
                id: sessionId,
                workspaceRoot: root,
                // Keep the name the sidebar shows when it exists; a node
                // captured before the conversation had a title must not rename
                // a conversation the user still recognises.
                ...(previous?.meta.title ? { title: previous.meta.title } : {}),
              })
            : {
                // No usable conversation: the node still OWNS a session, so
                // opening it later never borrows another node's transcript.
                meta: {
                  id: sessionId,
                  title: previous?.meta.title?.trim() || node?.message?.trim() || '回溯的节点',
                  createdAt: Date.now(),
                  updatedAt: Date.now(),
                  workspaceRoot: root,
                  run: { status: 'done' as const },
                },
                messages: [],
                blocks: [],
              }
        await this.writeSessionFile(file)
        conversationCommitted = true
        await writeSaga(root, { ...baseSaga, phase: 'conversation_committed' })

        const committed = await this.deps.service.restoreCommit(root, prepared.txId)
        nativeCommitted = true
        await writeSaga(root, { ...baseSaga, phase: 'native_committed' })
        await this.deps.service.restoreRecover(root)
        await this.cleanup(root, sessionId)
        sagaWritten = false
        // The node now owns this conversation for good. Binding only after the
        // files committed keeps a rolled-back attempt from adopting a session
        // that no longer exists.
        await bindNode(this.deps.configDir, root, commitId, sessionId)

        if (input.projectId) {
          const { patchMetaSession } = await import('../../local/meta-db.js')
          patchMetaSession(this.deps.configDir, sessionId, { projectId: input.projectId })
        }
        return {
          commitId: committed.commitId || commitId,
          sessionId,
          foreignConversation: parsed.kind === 'foreign',
          emptyConversation: parsed.kind !== 'tui',
        }
      } catch (error) {
        if (!nativeCommitted) {
          await this.deps.service.restoreAbort(root, prepared.txId).catch(() => undefined)
          if (conversationCommitted) {
            // The files are going back; the transcript must go back with them.
            if (previous) {
              await this.writeSessionFile(previous).catch(() => undefined)
            } else {
              await deleteSessionFile(this.deps.configDir, sessionId).catch(() => undefined)
            }
          }
          if (sagaWritten) await removeSaga(root).catch(() => undefined)
          await removeBackup(this.deps.configDir, sessionId).catch(() => undefined)
        }
        // After a native commit the pair is durable; keep the journal so the
        // next recover finalizes it rather than splitting files from transcript.
        throw error
      }
    } finally {
      restoring.delete(root)
    }
  }

  /**
   * Resolve anything a killed host left behind before acting on the root.
   *
   * Native reports its durable phase first. Committed means the conversation
   * was written and the files landed: only cleanup is due. Anything else is
   * rolled back on both sides, so the root never keeps one half.
   */
  private async recover(root: string): Promise<TimelineList['recovered']> {
    const saga = await readSaga(root)
    const native = await this.deps.service.restoreRecover(root)
    if (!saga) return 'none'
    if (saga.phase === 'native_committed' || native === 'committed') {
      await this.cleanup(root, saga.sessionId)
      return 'finalized'
    }
    const previous = await readBackup(this.deps.configDir, saga.sessionId)
    if (saga.previousExisted && previous) await this.writeSessionFile(previous)
    else if (!saga.previousExisted) await deleteSessionFile(this.deps.configDir, saga.sessionId)
    await this.cleanup(root, saga.sessionId)
    return 'rolled_back'
  }

  /**
   * Boot pass: finish or undo a restore a killed host left half-done.
   *
   * Only projects with a journal are touched, so an ordinary start costs a few
   * `stat` calls rather than a bdy-core spawn.
   */
  async recoverPending(): Promise<void> {
    if (!this.deps.service.available()) return
    const { listMetaProjects } = await import('../../local/meta-db.js')
    for (const project of listMetaProjects(this.deps.configDir)) {
      // `tree` is a local working tree with an engineering timeline; its
      // restored saga must be recovered on the next start too.
      if ((project.kind !== 'local' && project.kind !== 'tree') || !project.location) {
        continue
      }
      try {
        const resolved = await resolveTreeRoot(project.location)
        if ('error' in resolved) continue
        if (!(await readSaga(resolved.root))) continue
        await this.recover(resolved.root)
      } catch {
        /* one bad project must not stop the host from starting */
      }
    }
  }

  private async cleanup(root: string, sessionId: string): Promise<void> {
    await removeBackup(this.deps.configDir, sessionId)
    await removeSaga(root)
  }

  private assertUsable(root: string): void {
    if (!this.deps.service.available()) {
      throw new Error(this.deps.service.unavailableReason())
    }
    if (webSagaPresent(root)) {
      throw new TimelineConflict('网页端正在回溯这个项目，等它完成后再用桌面时间线')
    }
  }

  /**
   * A restore may only target the project the caller named.
   *
   * `location` is a plain path from the request, and a stale sidebar selection
   * (or a confused client) could name one project while restoring another.
   * The project id is the durable statement of where its files live, so the two
   * must resolve to the same root before the working tree is touched.
   */
  private async assertRestoreTarget(root: string, projectId?: string): Promise<void> {
    if (!projectId) return
    const { listMetaProjects } = await import('../../local/meta-db.js')
    const project = listMetaProjects(this.deps.configDir).find((row) => row.id === projectId)
    if (!project) throw new Error('项目不存在')
    if (project.kind === 'remote') throw new Error('远端项目没有本机时间线')
    // The default project has no location: its sessions live at the host cwd,
    // which `rootOf` already resolved.
    if (!project.location) return
    const resolved = await resolveTreeRoot(project.location)
    if ('error' in resolved) throw new Error(resolved.error)
    if (!samePath(resolved.root, root)) throw new Error('项目位置与时间线不一致')
  }

  /**
   * A node's conversation must not be pulled into another project: restore
   * replaces files AND the transcript, so a conversation bound elsewhere would
   * send every later tool call into the wrong directory.
   */
  private assertSessionBelongs(sessionId: string, root: string): void {
    const bound = getSessionWorkspace(sessionId)
    if (bound?.kind === 'remote') throw new Error('这个节点绑定的是远端会话')
    if (bound?.kind === 'local' && !samePath(bound.root, root)) {
      throw new Error('这个节点绑定的会话属于另一个项目')
    }
  }

  /**
   * Tie the conversation being snapshotted to this project.
   *
   * A conversation bound to another project must be refused: its messages
   * describe files elsewhere, and binding it here would make the next turn run
   * tools in the wrong directory.
   */
  private async claimSession(sessionId: string, root: string, storedRoot: string): Promise<void> {
    const bound = getSessionWorkspace(sessionId)
    if (bound?.kind === 'remote') {
      throw new Error('远端项目的会话不能存进本机项目时间线')
    }
    if (bound?.kind === 'local') {
      if (!samePath(bound.root, root)) {
        throw new Error('这个会话属于另一个项目，不能在当前项目下快照')
      }
      return
    }
    // No live binding: the stored header is the remaining evidence. The host's
    // own workspace (a session that never ran in a project) is adoptable;
    // another project's root must not be.
    if (storedRoot && !samePath(storedRoot, root) && !samePath(storedRoot, this.deps.defaultRoot)) {
      throw new Error('这个会话属于另一个项目，不能在当前项目下快照')
    }
    setSessionWorkspace(sessionId, localWorkspace(root))
  }

  /** A running turn writes files and the transcript; a restore would race both. */
  private async assertNoLiveRuns(root: string): Promise<void> {
    const feed = this.requireFeed()
    const candidates = new Set<string>()
    for (const row of (await feed.sessions?.()) ?? []) {
      if (row.workspaceRoot && samePath(row.workspaceRoot, root)) candidates.add(row.id)
    }
    for (const id of Object.values(await bindingsForRoot(this.deps.configDir, root))) {
      candidates.add(id)
    }
    for (const id of candidates) {
      const view = await feed.runState?.(id)
      if (view?.live) {
        throw new TimelineConflict('这个项目里有会话正在运行，先停止再回溯')
      }
    }
  }

  private requireFeed(): Feed {
    return this.deps.feed
  }

  private async rootOf(location: string): Promise<string> {
    const resolved = await resolveTreeRoot(location)
    if ('error' in resolved) throw new Error(resolved.error)
    return resolved.root
  }

  private async writeSessionFile(file: SessionFile): Promise<void> {
    const write = this.deps.feed.writeSessionFile
    if (!write) throw new Error('宿主不支持写入会话文件')
    await write.call(this.deps.feed, file)
  }
}
