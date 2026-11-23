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
  /** The real Git commit this node was taken at, when the worktree was clean. */
  gitSha?: string
  /** Extra parents of a merge node (the primary parent is `parentId`). */
  mergeSources?: string[]
  /** Parent node on a DIFFERENT branch: this node starts a line of its own. */
  forkedFrom?: { id: string; branch: string }
}

export type TimelineList = {
  root: string
  nodes: TimelineNode[]
  /** HEAD, i.e. the node whose files the working tree currently matches. */
  checkoutId: string
  /** Cleared once a host has adopted this root; the journal is resolved by then. */
  recovered: 'none' | 'finalized' | 'rolled_back'
}

/** What `bootstrap` did for one project. */
export type TimelineBootstrap = {
  root: string
  /** `.bdynd` exists and its mount completed (or was already complete). */
  initialized: boolean
  alreadyMounted: boolean
  origin?: string
  imported?: number
  /** Native nodes on the timeline after bootstrap (first snapshot included). */
  nodeCount: number
  /** This run took the first snapshot (the timeline had no native node). */
  firstSnapshot: boolean
  nodeId?: string
  sessionId?: string
  /** A run was writing in this project: nothing was touched, ask again later. */
  skipped?: 'busy'
}

/** A branch creation that now has a timeline node and a conversation. */
export type TimelineFork = {
  nodeId: string
  branch: string
  parentId: string | null
  baseSha: string
  timeMs: number
  message: string
  sessionId: string
}

export type TimelineBranchesPending = {
  root: string
  pending: { branch: string; baseSha: string; nodeId: string; timeMs: number }[]
  currentBranch: string
}

export type TimelineBranchesConsumed = {
  root: string
  forks: TimelineFork[]
  currentBranch: string
  /** Some conversation in this project is still running. */
  live: boolean
  liveSessions: string[]
}

/** A bootstrap stage failure, so the desktop can tell "tree exists, no snapshot". */
export class TimelineStageError extends Error {
  constructor(
    readonly stage: 'resolve' | 'init' | 'list' | 'session' | 'snapshot',
    message: string,
    readonly initialized: boolean,
  ) {
    super(message)
    this.name = 'TimelineStageError'
  }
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
  /**
   * A listed root is a root someone is looking at: arm its Git watcher here so
   * a later commit reaches the open timeline without a manual refresh.
   */
  onTreeListed?: (root: string) => void
}

/** The root is busy: a run or another restore owns it (maps to HTTP 409). */
export class TimelineConflict extends Error {}

/** One restore per root at a time: two would interleave file swaps. */
const restoring = new Set<string>()

/** One bootstrap per root: it may `git init` and commit. */
const bootstrapping = new Set<string>()

/** Concurrent branch consumption shares one call (the child serialises anyway). */
const consuming = new Map<string, Promise<TimelineBranchesConsumed>>()

/** Title that identifies the unattended repair conversation for a project. */
const REPAIR_TITLE = '工程树自动修复'

function samePath(a: string, b: string): boolean {
  return resolve(a) === resolve(b)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** A short, readable id for a fork's session title. */
function shortRef(id: string): string {
  const tail = id.includes(':') ? id.slice(id.lastIndexOf(':') + 1) : id
  return tail.slice(0, 8) || 'fork'
}

/**
 * The repair prompt. Deliberately assembled from typed fields only, never from
 * free text a client supplied: the model must not be told to do anything this
 * function does not say, and the run approves its own tool calls.
 */
function repairPrompt(
  root: string,
  input: { stage: string; message: string; nodeCount?: number },
): string {
  const stage = input.stage.trim().slice(0, 40) || 'unknown'
  const message = input.message.trim().slice(0, 800) || '（无错误信息）'
  return [
    `工程树初始化在第 ${stage} 步失败了，请先只读诊断，再修复到「重新执行初始化可以成功」。`,
    '',
    `项目根：${root}`,
    `失败阶段：${stage}`,
    `错误：${message}`,
    `已有时间线节点：${input.nodeCount ?? 0}`,
    '',
    '约束（必须遵守）：',
    '- 只允许读写这个项目根目录内的文件。',
    '- 禁止 `git reset --hard`、`git clean -fd`、`rm -rf`，禁止删除 `.bdynd/` 或用户文件。',
    '- 需要替换任何文件前，先把原文件备份到 `.bdynd/repair-backup/<时间戳>/`。',
    '- 不要 commit、不要切换分支、不要创建时间线快照；初始化由宿主重新执行。',
    '- 无法安全修复时说明原因并停止，不要冒险。',
    '',
    '完成后用一两句话说明原因和做了什么。',
  ].join('\n')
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

  /**
   * Auto-initialise the engineering tree for a project.
   *
   * The desktop calls this when a project is opened/created or switched to
   * node-tree mode. It is deliberately idempotent: `tree.init` keeps the
   * netdisk identity and skips a completed mount, and the first snapshot is
   * taken only when the timeline has no native node yet ("仅首次初始化").
   *
   * A live run in the project means nothing is touched: init runs `git init`
   * and a commit, which must not race a turn's tool writes.
   */
  async bootstrapProject(input: {
    location: string
    projectId?: string
    title?: string
  }): Promise<TimelineBootstrap> {
    let root: string
    try {
      root = await this.rootOf(input.location)
      this.assertUsable(root)
      await this.recover(root)
      await this.assertRestoreTarget(root, input.projectId)
    } catch (error) {
      throw new TimelineStageError('resolve', messageOf(error), false)
    }
    if (bootstrapping.has(root)) throw new TimelineConflict('这个项目正在初始化工程树')
    bootstrapping.add(root)
    try {
      if ((await this.liveSessionsFor(root)).length > 0) {
        return {
          root,
          initialized: false,
          alreadyMounted: false,
          nodeCount: 0,
          firstSnapshot: false,
          skipped: 'busy',
        }
      }

      let init: BdyTreeInit
      try {
        init = await this.deps.service.init(root)
      } catch (error) {
        throw new TimelineStageError('init', messageOf(error), false)
      }
      const mounted = {
        alreadyMounted: Boolean(init.alreadyMounted),
        ...(init.origin ? { origin: init.origin } : {}),
        ...(typeof init.imported === 'number' ? { imported: init.imported } : {}),
      }

      let nodes: BdyNode[]
      try {
        nodes = await this.deps.service.listNodes(root)
      } catch (error) {
        throw new TimelineStageError('list', messageOf(error), true)
      }
      const nodeCount = nodes.filter((node) => kindOf(node) === 'native').length
      if (nodeCount > 0) {
        return { root, initialized: true, ...mounted, nodeCount, firstSnapshot: false }
      }
      if ((await this.liveSessionsFor(root)).length > 0) {
        return {
          root,
          initialized: true,
          ...mounted,
          nodeCount,
          firstSnapshot: false,
          skipped: 'busy',
        }
      }

      let sessionId: string
      try {
        sessionId = await this.createEmptySession(
          root,
          input.title?.trim() || '工程树初始化',
          input.projectId,
        )
      } catch (error) {
        throw new TimelineStageError('session', messageOf(error), true)
      }
      try {
        const node = await this.snapshot({
          location: input.location,
          sessionId,
          message: '工程树初始化 · 首次快照',
        })
        return {
          root,
          initialized: true,
          ...mounted,
          nodeCount: nodeCount + 1,
          firstSnapshot: true,
          nodeId: node.commitId,
          sessionId,
        }
      } catch (error) {
        await deleteSessionFile(this.deps.configDir, sessionId).catch(() => undefined)
        throw new TimelineStageError('snapshot', messageOf(error), true)
      }
    } finally {
      bootstrapping.delete(root)
    }
  }

  /** Branch creations the Git hook recorded but the timeline does not show yet. */
  async pendingBranches(location: string): Promise<TimelineBranchesPending> {
    const root = await this.rootOf(location)
    this.assertUsable(root)
    const result = await this.deps.service.branchPending(root)
    return {
      root,
      pending: result.pending.map((item) => ({
        branch: item.branch,
        baseSha: item.baseSha,
        nodeId: item.nodeId,
        timeMs: item.timeMs ?? 0,
      })),
      currentBranch: result.currentBranch,
    }
  }

  /**
   * Turn pending branch creations into fork nodes plus their conversations.
   *
   * The reply is sent only after bdy-core has appended the nodes AND the
   * sessions exist, which is what the desktop's "blocking, then enter the fork"
   * flow relies on. Concurrent callers share one call: the child serialises
   * anyway, and the second one would otherwise re-do the session lookups.
   */
  async consumeBranches(location: string, projectId?: string): Promise<TimelineBranchesConsumed> {
    const root = await this.rootOf(location)
    this.assertUsable(root)
    const existing = consuming.get(root)
    if (existing) return existing
    const run = this.consumeBranchesNow(root, projectId).finally(() => consuming.delete(root))
    consuming.set(root, run)
    return run
  }

  private async consumeBranchesNow(
    root: string,
    projectId?: string,
  ): Promise<TimelineBranchesConsumed> {
    const result = await this.deps.service.branchConsume(root)
    const forks: TimelineFork[] = []
    for (const node of result.forks) {
      let sessionId = await bindingFor(this.deps.configDir, root, node.commitId)
      if (!sessionId) {
        sessionId = await this.createEmptySession(
          root,
          `分支 ${node.branch} · ${shortRef(node.gitSha || node.commitId)}`,
          projectId,
        )
        await bindNode(this.deps.configDir, root, node.commitId, sessionId)
      }
      forks.push({
        nodeId: node.commitId,
        branch: node.branch,
        parentId: node.parentId ?? null,
        baseSha: node.gitSha ?? '',
        timeMs: node.timeMs,
        message: node.message,
        sessionId,
      })
    }
    const liveSessions = await this.liveSessionsFor(root)
    return {
      root,
      forks,
      currentBranch: result.currentBranch,
      live: liveSessions.length > 0,
      liveSessions,
    }
  }

  /**
   * Start the unattended repair run for a failed bootstrap.
   *
   * The prompt is composed HERE, from the stage and message the desktop
   * reported — a client cannot hand the model arbitrary instructions — and the
   * run is the only one started with `autoApproveTools`.
   */
  async repairProject(input: {
    location: string
    projectId?: string
    stage: string
    message: string
    nodeCount?: number
  }): Promise<{ root: string; sessionId: string; started: boolean }> {
    const root = await this.rootOf(input.location)
    this.assertUsable(root)
    await this.assertRestoreTarget(root, input.projectId)
    const feed = this.deps.feed
    const sessionId =
      (await this.findRepairSession(root)) ??
      (await this.createEmptySession(root, REPAIR_TITLE, input.projectId))
    if (feed.isRunning?.(sessionId) ?? false) {
      // A previous attempt is still working; the desktop waits for its run end.
      return { root, sessionId, started: false }
    }
    if (!(feed.hasSession?.(sessionId) ?? false)) {
      await feed.session?.(sessionId)
    }
    feed.run(repairPrompt(root, input), {
      sessionId,
      autoApproveTools: true,
      displayPrompt: REPAIR_TITLE,
    })
    return { root, sessionId, started: true }
  }

  async list(location: string): Promise<TimelineList> {
    const root = await this.rootOf(location)
    this.assertUsable(root)
    this.deps.onTreeListed?.(root)
    const recovered = await this.recover(root)
    const [nodes, checkoutId, bindings] = await Promise.all([
      this.deps.service.listNodes(root),
      this.deps.service.checkout(root),
      bindingsForRoot(this.deps.configDir, root),
    ])
    // Every node the timeline holds — including Git commits imported from the
    // project's real history — so the workbench mirrors Git. `tree.list` in
    // bdy-core syncs Git first, so this is current even without the watcher.
    const byId = new Map(nodes.map((node) => [node.commitId, node]))
    return {
      root,
      nodes: nodes.map((node) => {
        const parent = node.parentId ? byId.get(node.parentId) : undefined
        const kind = kindOf(node)
        return {
          id: node.commitId,
          ...(node.parentId ? { parentId: node.parentId } : {}),
          branch: node.branch,
          seq: node.seq,
          message: node.message,
          timeMs: node.timeMs,
          kind,
          restorable: kind === 'native' && Boolean(node.manifestOid),
          sessionId: bindings[node.commitId] ?? null,
          ...(node.gitSha ? { gitSha: node.gitSha } : {}),
          ...(node.mergeSources?.length ? { mergeSources: node.mergeSources } : {}),
          ...(parent && parent.branch !== node.branch
            ? { forkedFrom: { id: parent.commitId, branch: parent.branch } }
            : {}),
        }
      }),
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

  /**
   * Content inspection of one node. Root resolution is shared with every other
   * timeline call, so a route cannot be talked into reading another project.
   */
  async treeStatus(location: string): Promise<{
    root: string
    head: string
    branch: string
    nodes: number
    nativeNodes: number
    branches: Array<{ branch: string; nodes: number; tip: string }>
  }> {
    const root = await this.rootOf(location)
    this.assertUsable(root)
    const [nodes, head] = await Promise.all([
      this.deps.service.listNodes(root),
      this.deps.service.checkout(root),
    ])
    const branches = new Map<string, { branch: string; nodes: number; tip: string }>()
    const tips = new Map<string, number>()
    for (const node of nodes) {
      const row = branches.get(node.branch) ?? { branch: node.branch, nodes: 0, tip: '' }
      row.nodes++
      if (!row.tip || node.seq > (tips.get(node.branch) ?? -1)) {
        row.tip = node.commitId
        tips.set(node.branch, node.seq)
      }
      branches.set(node.branch, row)
    }
    const headNode = nodes.find((node) => node.commitId === head)
    return {
      root,
      head,
      branch: headNode?.branch ?? '',
      nodes: nodes.length,
      nativeNodes: nodes.filter((node) => kindOf(node) === 'native').length,
      branches: [...branches.values()].sort((a, b) => a.branch.localeCompare(b.branch)),
    }
  }

  async treeManifest(location: string, commitId: string) {
    const root = await this.rootOf(location)
    this.assertUsable(root)
    return this.deps.service.manifest(root, commitId)
  }

  async treeFile(location: string, commitId: string, path: string, maxBytes?: number) {
    const root = await this.rootOf(location)
    this.assertUsable(root)
    return this.deps.service.file(root, commitId, path, maxBytes)
  }

  async treeDiff(location: string, from: string, to: string) {
    const root = await this.rootOf(location)
    this.assertUsable(root)
    return this.deps.service.diff(root, from, to)
  }

  async treeMergePlan(location: string, ours: string, theirs: string) {
    const root = await this.rootOf(location)
    this.assertUsable(root)
    return this.deps.service.mergePlan(root, ours, theirs)
  }

  /**
   * Apply a merge and bind the new node to the conversation that asked for it,
   * so the node tree opens the same chat instead of borrowing another node's.
   */
  async treeMergeApply(input: {
    location: string
    sessionId: string
    ours: string
    theirs: string
    message?: string
    conflictPolicy?: 'abort' | 'markers'
  }) {
    const root = await this.rootOf(input.location)
    this.assertUsable(root)
    // A merge writes the worktree; another turn writing into it would mix the
    // two. (The tool path excludes its own caller before reaching this.)
    await this.assertNoLiveRuns(root)
    const snapshot = await this.deps.feed.sessionSnapshot?.(input.sessionId)
    if (snapshot?.running) {
      throw new TimelineConflict('这个会话正在运行，等它结束再合并（合并要存一份完整的对话）')
    }
    const conversation = encodeConversation({
      sessionId: input.sessionId,
      title: snapshot?.title ?? '',
      createdAt: snapshot?.createdAt ?? Date.now(),
      workspaceRoot: root,
      messages: snapshot?.messages ?? [],
      blocks: snapshot?.blocks ?? [],
    })
    const result = await this.deps.service.mergeApply({
      root,
      ours: input.ours,
      theirs: input.theirs,
      ...(input.message ? { message: input.message } : {}),
      ...(input.conflictPolicy ? { conflictPolicy: input.conflictPolicy } : {}),
      conversation,
    })
    if (result.applied && result.commitId) {
      await bindNode(this.deps.configDir, root, result.commitId, input.sessionId)
    }
    return { root, ...result }
  }

  async treeIncrement(location: string, commitId: string, ref?: string) {
    const root = await this.rootOf(location)
    this.assertUsable(root)
    const result = await this.deps.service.increment(root, commitId, ref)
    return { root, ...result }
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

  /**
   * A running turn writes files and the transcript; a restore or a checkout
   * would race both. `exceptSessionId` lets the operation that a live
   * conversation itself asked for through — its own writes are what it is
   * switching away from, not a concurrent writer.
   */
  async assertNoLiveRuns(root: string, exceptSessionId?: string): Promise<void> {
    const feed = this.requireFeed()
    const candidates = new Set<string>()
    for (const row of (await feed.sessions?.()) ?? []) {
      if (row.workspaceRoot && samePath(row.workspaceRoot, root)) candidates.add(row.id)
    }
    for (const id of Object.values(await bindingsForRoot(this.deps.configDir, root))) {
      candidates.add(id)
    }
    if (exceptSessionId) candidates.delete(exceptSessionId)
    for (const id of candidates) {
      const view = await feed.runState?.(id)
      if (view?.live) {
        throw new TimelineConflict('这个项目里有会话正在运行，先停止再操作')
      }
    }
  }

  private requireFeed(): Feed {
    return this.deps.feed
  }

  /**
   * A durable, empty conversation bound to `root`.
   *
   * Bootstrap and branch forks both need a session that exists BEFORE the node
   * does: the node's snapshot/binding names it, and a restarted host must find
   * it on disk rather than invent a new one.
   */
  private async createEmptySession(
    root: string,
    title: string,
    projectId?: string,
  ): Promise<string> {
    const sessionId = newSessionId()
    const now = Date.now()
    await this.writeSessionFile({
      meta: {
        id: sessionId,
        title: title.trim().slice(0, 60) || '新对话',
        createdAt: now,
        updatedAt: now,
        workspaceRoot: root,
        run: { status: 'done' as const },
      },
      messages: [],
      blocks: [],
    })
    setSessionWorkspace(sessionId, localWorkspace(root))
    if (projectId) {
      const { patchMetaSession } = await import('../../local/meta-db.js')
      patchMetaSession(this.deps.configDir, sessionId, { projectId })
    }
    return sessionId
  }

  /** Conversations of this project whose run loop is alive in this process. */
  private async liveSessionsFor(root: string): Promise<string[]> {
    const candidates = new Set<string>()
    for (const row of (await this.deps.feed.sessions?.()) ?? []) {
      if (row.workspaceRoot && samePath(row.workspaceRoot, root)) candidates.add(row.id)
    }
    for (const id of Object.values(await bindingsForRoot(this.deps.configDir, root))) {
      candidates.add(id)
    }
    const live: string[] = []
    for (const id of candidates) {
      const view = await this.deps.feed.runState?.(id)
      if (view?.live) live.push(id)
    }
    return live
  }

  /** The repair conversation for this project, when one was already created. */
  private async findRepairSession(root: string): Promise<string | null> {
    for (const row of (await this.deps.feed.sessions?.()) ?? []) {
      if (row.title?.trim() !== REPAIR_TITLE) continue
      if (!row.workspaceRoot || !samePath(row.workspaceRoot, root)) continue
      return row.id
    }
    return null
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
