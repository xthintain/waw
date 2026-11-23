/**
 * The `cmd::tree::*` tools' view of the host's bdy-core child.
 *
 * The tools are offered per conversation (only where `.bdynd` exists), and a
 * snapshot they take owns the conversation that asked for it — so this port
 * reads the session file and writes the node→session binding itself. It does
 * not go through `TimelineService`: that path refuses to snapshot a running
 * conversation, which is exactly when a model asks to add a node.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type {
  TreePort,
  TreePortCheckout,
  TreePortDiff,
  TreePortFile,
  TreePortIncrement,
  TreePortManifest,
  TreePortMergeInput,
  TreePortMergePlan,
  TreePortMergeResult,
  TreePortNode,
  TreePortSnapshot,
  TreePortSnapshotInput,
  TreePortStatus,
} from '../../agent/desktop-ports/types.js'
import { encodeConversation } from './bdy-conversation.js'
import { bindNode } from './bdy-bindings.js'
import { loadSession } from '../../local/history.js'
import type { BdyService } from './bdy-service.js'

function kindOf(kind: string | undefined, id: string): 'native' | 'git' {
  if (kind === 'git_commit') return 'git'
  if (!kind && id.startsWith('git:')) return 'git'
  return 'native'
}

export function bdyTreePort(input: {
  service: BdyService
  configDir: string
  /**
   * Resolves whether another conversation is running in `root`. The
   * composition root binds it after `TimelineService` exists.
   */
  assertNoLiveRuns?: (root: string, exceptSessionId?: string) => Promise<void>
}): TreePort {
  const { service, configDir, assertNoLiveRuns } = input

  const snapshotConversation = async (sessionId: string, root: string): Promise<unknown> => {
    const file = await loadSession(configDir, sessionId)
    return encodeConversation({
      sessionId,
      title: file?.meta.title ?? '',
      createdAt: file?.meta.createdAt ?? Date.now(),
      workspaceRoot: root,
      messages: file?.messages ?? [],
      blocks: file?.blocks ?? [],
    })
  }

  return {
    available: () => service.available(),
    unavailableReason: () => service.unavailableReason(),
    isNodeTree: (root: string): boolean => existsSync(join(root, '.bdynd', 'config.json')),

    async list(root: string): Promise<TreePortNode[]> {
      const nodes = await service.listNodes(root)
      return nodes.map((node) => ({
        id: node.commitId,
        ...(node.parentId ? { parentId: node.parentId } : {}),
        ...(node.mergeSources?.length ? { mergeSources: node.mergeSources } : {}),
        branch: node.branch,
        seq: node.seq,
        message: node.message,
        timeMs: node.timeMs,
        kind: kindOf(node.kind, node.commitId),
        ...(node.gitSha ? { gitSha: node.gitSha } : {}),
        ...(node.manifestOid ? { manifestOid: node.manifestOid } : {}),
      }))
    },

    async status(root: string): Promise<TreePortStatus> {
      const [nodes, head] = await Promise.all([service.listNodes(root), service.checkout(root)])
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
        head,
        branch: headNode?.branch ?? '',
        nodes: nodes.length,
        nativeNodes: nodes.filter((node) => kindOf(node.kind, node.commitId) === 'native').length,
        branches: [...branches.values()].sort((a, b) => a.branch.localeCompare(b.branch)),
      }
    },

    manifest(root: string, commitId: string): Promise<TreePortManifest> {
      return service.manifest(root, commitId)
    },

    diff(root: string, from: string, to: string): Promise<TreePortDiff> {
      return service.diff(root, from, to)
    },

    file(root: string, commitId: string, path: string, maxBytes?: number): Promise<TreePortFile> {
      return service.file(root, commitId, path, maxBytes)
    },

    async snapshot(input: TreePortSnapshotInput): Promise<TreePortSnapshot> {
      const conversation = await snapshotConversation(input.sessionId, input.root)
      const result = await service.snapshot({
        root: input.root,
        message: input.message,
        ...(input.parentId ? { parentId: input.parentId } : {}),
        conversation,
      })
      await bindNode(configDir, input.root, result.commitId, input.sessionId)
      return {
        commitId: result.commitId,
        ...(result.parentId ? { parentId: result.parentId } : {}),
        seq: result.seq,
        branch: result.branch,
        message: result.message,
        ...(result.forked ? { forked: true } : {}),
        sessionId: input.sessionId,
      }
    },

    async increment(root: string, commitId: string, ref?: string): Promise<TreePortIncrement> {
      const result = await service.increment(root, commitId, ref)
      return {
        imported: result.imported,
        branch: result.branch,
        ...(result.head ? { head: result.head } : {}),
        nodes: (result.nodes ?? []).map((node) => ({
          id: node.commitId,
          ...(node.parentId ? { parentId: node.parentId } : {}),
          branch: node.branch,
          seq: node.seq,
          message: node.message,
          timeMs: node.timeMs,
          kind: kindOf(node.kind, node.commitId),
          ...(node.gitSha ? { gitSha: node.gitSha } : {}),
          ...(node.manifestOid ? { manifestOid: node.manifestOid } : {}),
        })),
      }
    },

    async checkout(
      root: string,
      commitId: string,
      callerSessionId?: string,
    ): Promise<TreePortCheckout> {
      // Rewriting the worktree while another turn writes into it would mix
      // the two. The caller's own run is the exception: this is its change.
      await assertNoLiveRuns?.(root, callerSessionId)
      const result = await service.switchNode(root, commitId)
      return {
        commitId: result.commitId,
        ...(result.kind ? { kind: result.kind } : {}),
        ...(result.worktreePath ? { worktreePath: result.worktreePath } : {}),
        ...(result.conversation ? { conversation: result.conversation } : {}),
      }
    },

    mergePlan(root: string, ours: string, theirs: string): Promise<TreePortMergePlan> {
      return service.mergePlan(root, ours, theirs)
    },

    async mergeApply(input: TreePortMergeInput): Promise<TreePortMergeResult> {
      // A merge writes the worktree; the caller's own run is the exception.
      await assertNoLiveRuns?.(input.root, input.sessionId)
      const conversation = await snapshotConversation(input.sessionId, input.root)
      return service.mergeApply({
        root: input.root,
        ours: input.ours,
        theirs: input.theirs,
        ...(input.message ? { message: input.message } : {}),
        ...(input.conflictPolicy ? { conflictPolicy: input.conflictPolicy } : {}),
        conversation,
      })
    },
  }
}
