// Typed wrappers over the bdy-core `tree.*` RPCs the desktop timeline needs.
// `tree.init` is deliberately absent: it mounts Git history and can `git init`
// a fresh folder. Snapshots/list/restore work on a plain `.bdynd` store, which
// is what a local-only timeline wants.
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

// Snapshots walk the whole working tree and restores rewrite it; both can run
// for minutes on a real project, while a status call should fail fast.
const LIST_TIMEOUT_MS = 30_000
const MUTATE_TIMEOUT_MS = 10 * 60_000
const RECOVER_TIMEOUT_MS = 2 * 60_000

export class BdyService {
  constructor(private readonly core: BdyCore) {}

  available(): boolean {
    return this.core.available()
  }

  unavailableReason(): string {
    return this.core.unavailableReason()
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
