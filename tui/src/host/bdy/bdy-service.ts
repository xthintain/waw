// Typed wrappers over the bdy-core `tree.*` RPCs the desktop timeline needs.
// `tree.init` is only used by the explicit 工程树 project creation flow: it
// mounts Git history and can `git init` a fresh folder, so ordinary local
// projects never trigger it. Snapshots/list/restore work on a plain `.bdynd`.
import type { BdyCore } from './bdy-core.js'
import type {
  BdyNetdiskListing,
  BdyNetdiskMkdir,
  BdyNetdiskRemoved,
  BdyNetdiskTransfer,
  BdyNetdiskTransferResult,
  BdySpace as BdyNetdiskSpace,
} from '../../agent/desktop-ports/types.js'

export type BdyNode = {
  commitId: string
  parentId?: string
  branch: string
  seq: number
  message: string
  timeMs: number
  gitSha?: string
  manifestOid?: string
  kind?: string
  /** Extra parents of a merge node; the primary parent stays `parentId`. */
  mergeSources?: string[]
}

export type BdyManifestFile = {
  path: string
  oid: string
  sha256: string
  size: number
  mode?: number
}

export type BdyManifest = {
  commitId: string
  message?: string
  manifestOid: string
  files: BdyManifestFile[]
  totalBytes: number
}

export type BdyFile = {
  commitId: string
  path: string
  oid: string
  size: number
  binary?: boolean
  truncated?: boolean
  text?: string
}

export type BdyDiffFile = {
  path: string
  status: 'added' | 'modified' | 'deleted'
  additions?: number
  deletions?: number
  fromOid?: string
  toOid?: string
}

export type BdyDiff = {
  from: string
  to: string
  files: BdyDiffFile[]
  additions: number
  deletions: number
  added: number
  modified: number
  deleted: number
}

export type BdyMergeFile = {
  path: string
  status: 'added' | 'modified' | 'deleted' | 'conflict'
  ours?: string
  theirs?: string
  conflict?: 'content' | 'binary' | 'delete_modify'
  additions?: number
  deletions?: number
}

export type BdyMergePlan = {
  ours: string
  theirs: string
  baseId?: string
  relation: 'same' | 'fast_forward' | 'contained' | 'diverged' | 'unrelated'
  files: BdyMergeFile[]
  conflicts: number
  additions: number
  deletions: number
}

export type BdyMergeResult = {
  applied: boolean
  commitId?: string
  parentId?: string
  branch?: string
  seq?: number
  message?: string
  relation: BdyMergePlan['relation']
  conflicts: number
  conflictPaths?: string[]
  filesChanged: number
  markers?: boolean
  sync?: {
    state: string
    reason?: string
    pending: number
    message?: string
  }
}

export type BdyIncrement = {
  imported: number
  nodes?: BdyNode[]
  branch: string
  head?: string
}

export type BdySwitch = {
  commitId: string
  worktreePath?: string
  kind?: string
  conversation?: unknown
}

export type BdySnapshot = {
  commitId: string
  parentId?: string
  seq: number
  branch: string
  message: string
  forked?: boolean
}

export type BdyRestorePrepared = {
  txId: string
  commitId: string
  kind?: string
  worktreePath?: string
  conversation?: unknown
}

/** Journal phase reported by `tree.restore.recover`. */
export type BdyRestorePhase = 'none' | 'prepared' | 'applied' | 'committed'

export type BdyNetdiskProject = {
  projectId: string
  name: string
  bound: boolean
}

/** Result of `tree.init`: `.bdynd` created, Git mounted, first backup queued. */
export type BdyTreeInit = {
  dir: string
  origin?: string
  backupOnce?: boolean
  backupManifestOid?: string
  imported?: number
  /** A previous mount was found; git history was not re-imported. */
  alreadyMounted?: boolean
}

/** One unconsumed Git branch creation (from the reference-transaction hook). */
export type BdyBranchInfo = {
  branch: string
  baseSha: string
  nodeId: string
  timeMs?: number
}

export type BdyBranchesPending = {
  pending: BdyBranchInfo[]
  currentBranch: string
}

/** Fork nodes created by one consume call, plus the branch Git is on. */
export type BdyBranchesConsume = {
  forks: BdyNode[]
  consumed: number
  currentBranch: string
}

export type BdyNetdiskStatus = {
  appRoot: string
  userVisibleRoot: string
  remoteRoot: string
  tokenValid: boolean
  expiresAt: string
  hasApp: boolean
  exception: boolean
  reason: string
  pending: number
  waitMessage?: string
  project?: BdyNetdiskProject
  syncDiagnostic?: Record<string, unknown>
  syncAttempt?: number
  syncNextRetryMs?: number
  syncCommitId?: string
}

export type BdyBranchTip = {
  ref: string
  branch: string
  tip?: string
  updatedAtMs?: number
  nodeCount: number
}

export type BdyRemoteProject = {
  remoteRoot: string
  dirName: string
  name: string
  projectId?: string
  createdAtMs?: number
  defaultBranch?: string
  hasProjectFile: boolean
  branches: BdyBranchTip[]
  bound: boolean
}

export type BdyPullBranch = {
  ref: string
  branch: string
  action: 'new' | 'fast_forward' | 'up_to_date' | 'diverged'
  localTip?: string
  remoteTip?: string
  importedNodes: number
  keptAs?: string
}

export type BdyPullReport = {
  projectId?: string
  projectName?: string
  adopted?: boolean
  remoteRoot: string
  branches: BdyPullBranch[]
  nodesImported: number
  blocksDownloaded: number
  dryRun?: boolean
  warnings: string[]
}

export type BdyBindResult = {
  projectId: string
  name: string
  remoteRoot: string
  created: boolean
  adopted: boolean
  branches: BdyBranchTip[]
}

export type BdyVerifyBranch = {
  ref: string
  localTip?: string
  remoteTip?: string
  state: 'synced' | 'ahead' | 'behind' | 'diverged' | 'local_only' | 'remote_only'
  nodeCount?: number
}

export type BdyVerifyReport = {
  projectId?: string
  projectName?: string
  bound: boolean
  remoteRoot: string
  branches: BdyVerifyBranch[]
  synced: number
  ahead: number
  behind: number
  diverged: number
  localOnly: number
  remoteOnly: number
  pending: number
}

export type BdyNetdiskDevice = {
  deviceCode: string
  userCode: string
  verificationUrl: string
  qrcodeUrl: string
  expiresIn: number
  interval: number
}

export type BdyNetdiskFlush = {
  synced: number
  pending: number
  remoteRoot: string
  state: string
}

export type BdyNetdiskPollResult = {
  imported: boolean
  flush?: BdyNetdiskFlush
  flushError?: string
}

// Snapshots walk the whole working tree and restores rewrite it; both can run
// for minutes on a real project, while a status call should fail fast.
const LIST_TIMEOUT_MS = 30_000
const MUTATE_TIMEOUT_MS = 10 * 60_000
const RECOVER_TIMEOUT_MS = 2 * 60_000
/** A catch-up sync imports a node per unseen commit; same budget as recovery. */
const SYNC_TIMEOUT_MS = RECOVER_TIMEOUT_MS
// Baidu's endpoint is on the far side of the network; Go has no client timeout,
// so this budget is also the point where the child gets recycled.
const NETDISK_READ_TIMEOUT_MS = 20_000
// A mkdir/rm/cp/mv round trip waits on Baidu's API, not on us; 60s is the same
// budget the web tool uses. Bounded, because the child also serves the timeline.
const NETDISK_MUTATE_TIMEOUT_MS = 60_000
const NETDISK_AUTH_TIMEOUT_MS = 30_000
const NETDISK_PROJECTS_TIMEOUT_MS = 30_000
const NETDISK_BIND_TIMEOUT_MS = 60_000
const NETDISK_VERIFY_TIMEOUT_MS = 60_000
// A pull downloads every missing node block of every remote branch; it is
// idempotent, so a timeout must not recycle the child mid-import.
const NETDISK_PULL_TIMEOUT_MS = 10 * 60_000
const NETDISK_SYNC_TIMEOUT_MS = 10 * 60_000

export class BdyService {
  constructor(private readonly core: BdyCore) {}

  available(): boolean {
    return this.core.available()
  }

  unavailableReason(): string {
    return this.core.unavailableReason()
  }

  /**
   * Mount an engineering tree at `root`.
   *
   * Creates `.bdynd/`, imports or initialises Git, installs the post-commit
   * hook and captures the one-time branch-tip backup. This can walk years of
   * history, so it gets the mutate budget; killing the child mid-import would
   * leave a half-written index, hence no `recycleOnTimeout`.
   */
  async init(root: string, remoteRoot?: string): Promise<BdyTreeInit> {
    return this.core.call<BdyTreeInit>(
      'tree.init',
      { root, ...(remoteRoot ? { remoteRoot } : {}) },
      { timeoutMs: MUTATE_TIMEOUT_MS },
    )
  }

  async listNodes(root: string): Promise<BdyNode[]> {
    const result = await this.core.call<{ nodes?: BdyNode[] }>(
      'tree.list',
      { root },
      { timeoutMs: LIST_TIMEOUT_MS },
    )
    return Array.isArray(result?.nodes) ? result.nodes : []
  }

  /**
   * Import commits the timeline does not know yet and re-arm the Git hooks.
   *
   * Idempotent, and the first call after a long history can be slow (one node
   * per commit), hence its own budget. `tree.list` runs the same sync, so this
   * is only the watcher's proactive entry.
   */
  async syncTree(root: string): Promise<{ changed: boolean; added: number }> {
    const result = await this.core.call<{ changed?: boolean; added?: number }>(
      'tree.sync',
      { root },
      { timeoutMs: SYNC_TIMEOUT_MS },
    )
    return { changed: result?.changed === true, added: result?.added ?? 0 }
  }

  /** Branch creations the hook recorded but no timeline node represents yet. */
  async branchPending(root: string): Promise<BdyBranchesPending> {
    const result = await this.core.call<BdyBranchesPending>(
      'tree.branches.pending',
      { root },
      { timeoutMs: LIST_TIMEOUT_MS },
    )
    return {
      pending: Array.isArray(result?.pending) ? result.pending : [],
      currentBranch: result?.currentBranch ?? '',
    }
  }

  /**
   * Turn pending branch creations into fork nodes.
   *
   * Serialised by bdy-core's process-wide lock, which is what makes the desktop's
   * "blocking, then enter the fork" flow meaningful: when this resolves, the node
   * and its branch ref exist.
   */
  async branchConsume(root: string): Promise<BdyBranchesConsume> {
    const result = await this.core.call<BdyBranchesConsume>(
      'tree.branches.consume',
      { root },
      { timeoutMs: MUTATE_TIMEOUT_MS },
    )
    return {
      forks: Array.isArray(result?.forks) ? result.forks : [],
      consumed: result?.consumed ?? 0,
      currentBranch: result?.currentBranch ?? '',
    }
  }

  async snapshot(input: {
    root: string
    message: string
    parentId?: string
    conversation: unknown
  }): Promise<BdySnapshot> {
    return this.core.call<BdySnapshot>(
      'tree.snapshot',
      {
        root: input.root,
        message: input.message,
        ...(input.parentId ? { parentId: input.parentId } : {}),
        conversation: input.conversation,
      },
      { timeoutMs: MUTATE_TIMEOUT_MS },
    )
  }

  async manifest(root: string, commitId: string): Promise<BdyManifest> {
    return this.core.call<BdyManifest>(
      'tree.manifest',
      { root, commitId },
      { timeoutMs: LIST_TIMEOUT_MS },
    )
  }

  async file(root: string, commitId: string, path: string, maxBytes?: number): Promise<BdyFile> {
    return this.core.call<BdyFile>(
      'tree.file',
      { root, commitId, path, ...(maxBytes ? { maxBytes } : {}) },
      { timeoutMs: LIST_TIMEOUT_MS },
    )
  }

  async diff(root: string, from: string, to: string): Promise<BdyDiff> {
    return this.core.call<BdyDiff>('tree.diff', { root, from, to }, { timeoutMs: LIST_TIMEOUT_MS })
  }

  async mergePlan(root: string, ours: string, theirs: string): Promise<BdyMergePlan> {
    return this.core.call<BdyMergePlan>(
      'tree.merge.plan',
      { root, ours, theirs },
      { timeoutMs: MUTATE_TIMEOUT_MS },
    )
  }

  async mergeApply(input: {
    root: string
    ours: string
    theirs: string
    message?: string
    conflictPolicy?: 'abort' | 'markers'
    conversation?: unknown
  }): Promise<BdyMergeResult> {
    return this.core.call<BdyMergeResult>('tree.merge.apply', input, {
      timeoutMs: MUTATE_TIMEOUT_MS,
    })
  }

  async increment(root: string, commitId: string, ref?: string): Promise<BdyIncrement> {
    return this.core.call<BdyIncrement>(
      'tree.increment',
      { root, commitId, ...(ref ? { ref } : {}) },
      { timeoutMs: MUTATE_TIMEOUT_MS },
    )
  }

  async switchNode(root: string, commitId: string): Promise<BdySwitch> {
    return this.core.call<BdySwitch>(
      'tree.switch',
      { root, commitId },
      {
        timeoutMs: MUTATE_TIMEOUT_MS,
      },
    )
  }

  async checkout(root: string): Promise<string> {
    const result = await this.core.call<{ commitId?: string }>(
      'tree.checkout',
      { root },
      { timeoutMs: LIST_TIMEOUT_MS },
    )
    return typeof result?.commitId === 'string' ? result.commitId : ''
  }

  async restorePrepare(root: string, commitId: string): Promise<BdyRestorePrepared> {
    return this.core.call<BdyRestorePrepared>(
      'tree.restore.prepare',
      { root, commitId },
      { timeoutMs: MUTATE_TIMEOUT_MS },
    )
  }

  async restoreCommit(root: string, txId: string): Promise<{ commitId?: string }> {
    return this.core.call<{ commitId?: string }>(
      'tree.restore.commit',
      { root, txId },
      { timeoutMs: MUTATE_TIMEOUT_MS },
    )
  }

  async restoreAbort(root: string, txId: string): Promise<void> {
    await this.core.call('tree.restore.abort', { root, txId }, { timeoutMs: MUTATE_TIMEOUT_MS })
  }

  async netdiskStatus(root: string): Promise<BdyNetdiskStatus> {
    return this.core.call<BdyNetdiskStatus>(
      'netdisk.status',
      { root },
      { timeoutMs: NETDISK_READ_TIMEOUT_MS, recycleOnTimeout: true },
    )
  }

  /** Starts the device flow. Needs app credentials in bdy-core's config. */
  async netdiskAuthBegin(): Promise<BdyNetdiskDevice> {
    return this.core.call<BdyNetdiskDevice>('netdisk.auth.begin', undefined, {
      timeoutMs: NETDISK_AUTH_TIMEOUT_MS,
      recycleOnTimeout: true,
    })
  }

  /**
   * One poll tick. With a root, a successful login also replays the pending
   * upload queue; without one it only stores the token.
   */
  async netdiskAuthPoll(deviceCode: string, root?: string): Promise<BdyNetdiskPollResult> {
    return this.core.call<BdyNetdiskPollResult>(
      'netdisk.auth.poll',
      { deviceCode, ...(root ? { root } : {}) },
      { timeoutMs: NETDISK_AUTH_TIMEOUT_MS, recycleOnTimeout: true },
    )
  }

  /** Lists remote project roots under the app sandbox. */
  async netdiskProjects(root?: string): Promise<BdyRemoteProject[]> {
    const result = await this.core.call<{ repos?: BdyRemoteProject[] }>(
      'netdisk.projects',
      root ? { root } : {},
      { timeoutMs: NETDISK_PROJECTS_TIMEOUT_MS, recycleOnTimeout: true },
    )
    return Array.isArray(result?.repos) ? result.repos : []
  }

  /** Aligns a local project with one remote project identity. */
  async netdiskBind(input: {
    root: string
    projectId?: string
    remoteRoot?: string
    name?: string
  }): Promise<BdyBindResult> {
    return this.core.call<BdyBindResult>('netdisk.bind', input, {
      timeoutMs: NETDISK_BIND_TIMEOUT_MS,
      recycleOnTimeout: true,
    })
  }

  /** Pulls remote branches into the local timeline (never overwrites). */
  async netdiskPull(root: string, dryRun = false): Promise<BdyPullReport> {
    return this.core.call<BdyPullReport>('netdisk.pull', dryRun ? { root, dryRun } : { root }, {
      timeoutMs: NETDISK_PULL_TIMEOUT_MS,
    })
  }

  /** Read-only comparison of local refs with the remote index. */
  async netdiskVerify(root: string): Promise<BdyVerifyReport> {
    return this.core.call<BdyVerifyReport>(
      'netdisk.verify',
      { root },
      {
        timeoutMs: NETDISK_VERIFY_TIMEOUT_MS,
        recycleOnTimeout: true,
      },
    )
  }

  /** Flushes the queued snapshots now (the retry loop does it on its own). */
  async netdiskSync(root: string): Promise<BdyNetdiskFlush> {
    return this.core.call<BdyNetdiskFlush>(
      'netdisk.sync.flush',
      { root },
      {
        timeoutMs: NETDISK_SYNC_TIMEOUT_MS,
      },
    )
  }

  // ---- netdisk commands (the `bdy::*` tools) -------------------------------
  //
  // These share the child with the timeline and the settings routes, and that
  // child serves one request at a time. A 20s read budget therefore also delays a
  // concurrent `tree.snapshot` — which is why reads stay short and mutations are
  // the only long ones. NONE of them recycles the child on timeout: the timeline's
  // restore path is explicitly unsafe to interrupt, and a tool call is not a
  // reason to kill a snapshot in flight.
  //
  // `space` / path semantics live in Go (`netdisk_cmd.go`): a relative path is
  // resolved against the space root there. Rewriting paths here would be a second
  // implementation of the one rule that decides where a delete lands.

  async netdiskLs(params: { path?: string; space?: BdyNetdiskSpace }): Promise<BdyNetdiskListing> {
    return this.core.call<BdyNetdiskListing>(
      'netdisk.ls',
      compact({ space: params.space, path: params.path }),
      { timeoutMs: NETDISK_READ_TIMEOUT_MS },
    )
  }

  async netdiskSearch(params: {
    key: string
    path?: string
    space?: BdyNetdiskSpace
  }): Promise<BdyNetdiskListing> {
    return this.core.call<BdyNetdiskListing>(
      'netdisk.search',
      compact({ space: params.space, path: params.path, key: params.key }),
      { timeoutMs: NETDISK_READ_TIMEOUT_MS },
    )
  }

  async netdiskMkdir(params: {
    path: string
    parents?: boolean
    space?: BdyNetdiskSpace
  }): Promise<BdyNetdiskMkdir> {
    return this.core.call<BdyNetdiskMkdir>(
      'netdisk.mkdir',
      compact({ space: params.space, path: params.path, parents: params.parents }),
      { timeoutMs: NETDISK_MUTATE_TIMEOUT_MS },
    )
  }

  async netdiskRm(params: {
    path?: string
    paths?: string[]
    space?: BdyNetdiskSpace
  }): Promise<BdyNetdiskRemoved> {
    return this.core.call<BdyNetdiskRemoved>(
      'netdisk.rm',
      compact({ space: params.space, path: params.path, paths: params.paths }),
      { timeoutMs: NETDISK_MUTATE_TIMEOUT_MS },
    )
  }

  async netdiskCp(params: BdyNetdiskTransfer): Promise<BdyNetdiskTransferResult> {
    return this.core.call<BdyNetdiskTransferResult>(
      'netdisk.cp',
      compact({ space: params.space, from: params.from, to: params.to }),
      { timeoutMs: NETDISK_MUTATE_TIMEOUT_MS },
    )
  }

  async netdiskMv(params: BdyNetdiskTransfer): Promise<BdyNetdiskTransferResult> {
    return this.core.call<BdyNetdiskTransferResult>(
      'netdisk.mv',
      compact({ space: params.space, from: params.from, to: params.to }),
      { timeoutMs: NETDISK_MUTATE_TIMEOUT_MS },
    )
  }

  async restoreRecover(root: string): Promise<BdyRestorePhase> {
    const result = await this.core.call<{ phase?: string }>(
      'tree.restore.recover',
      { root },
      { timeoutMs: RECOVER_TIMEOUT_MS },
    )
    const phase = result?.phase
    if (phase === 'prepared' || phase === 'applied' || phase === 'committed' || phase === 'none') {
      return phase
    }
    return 'none'
  }
}

/**
 * Drop keys whose value is `undefined` / `null`.
 *
 * bdy-core reads its params through `omitempty`, so an explicit `"path": null`
 * would fail to unmarshal into a string rather than mean "not given".
 */
function compact(input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined || value === null) continue
    out[key] = value
  }
  return out
}
