// Typed wrappers over the bdy-core `tree.*` RPCs the desktop timeline needs.
// `tree.init` is only used by the explicit 工程树 project creation flow: it
// mounts Git history and can `git init` a fresh folder, so ordinary local
// projects never trigger it. Snapshots/list/restore work on a plain `.bdynd`.
import type { BdyCore } from './bdy-core.js'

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

/** Result of `tree.init`: `.bdynd` created, Git mounted, first backup queued. */
export type BdyTreeInit = {
  dir: string
  origin?: string
  backupOnce?: boolean
  backupManifestOid?: string
  imported?: number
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
  syncDiagnostic?: Record<string, unknown>
  syncAttempt?: number
  syncNextRetryMs?: number
  syncCommitId?: string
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
// Baidu's endpoint is on the far side of the network; Go has no client timeout,
// so this budget is also the point where the child gets recycled.
const NETDISK_READ_TIMEOUT_MS = 20_000
const NETDISK_AUTH_TIMEOUT_MS = 30_000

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
