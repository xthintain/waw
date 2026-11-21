import type { DesignTree } from '@waw/shared-types'
import { isOlderUpdate } from '../slash/updated-at'

/**
 * 前端设计树缓存，按会话分键。
 *
 * 权威在 TUI 宿主（`.waw/design/<sessionId>.json`），经 `design_tree_updated`
 * 与连接快照同步。连接快照和重放帧可能乱序到达，所以先比 `revision`，同版本
 * 再比 `updatedAt`：验证结论的写入不动 revision，只动 updatedAt。
 */
const cached = new Map<string, DesignTree>()
let version = 0
const listeners = new Set<() => void>()

function emit(): void {
  version += 1
  for (const listener of listeners) listener()
}

export function subscribeDesignTrees(onStoreChange: () => void): () => void {
  listeners.add(onStoreChange)
  return () => {
    listeners.delete(onStoreChange)
  }
}

export function getDesignTreeVersion(): number {
  return version
}

export function readDesignTreeFor(sessionId?: string | null): DesignTree | null {
  if (!sessionId || sessionId === 'new') return null
  const tree = cached.get(sessionId)
  return tree ? structuredClone(tree) : null
}

export function syncDesignTreeFromServer(
  sessionId: string | undefined | null,
  tree: DesignTree | null | undefined,
): void {
  if (!sessionId || sessionId === 'new') return
  if (!tree) {
    if (!cached.has(sessionId)) return
    cached.delete(sessionId)
    emit()
    return
  }
  const previous = cached.get(sessionId)
  if (previous) {
    if (tree.revision < previous.revision) return
    if (tree.revision === previous.revision && isOlderUpdate(tree.updatedAt, previous.updatedAt)) {
      return
    }
  }
  cached.set(sessionId, structuredClone(tree))
  emit()
}

/** Nodes the model finished but the user has not confirmed yet. */
export function designTreeAwaiting(sessionId?: string | null): number {
  const tree = sessionId ? cached.get(sessionId) : undefined
  if (!tree) return 0
  return tree.nodes.filter((node) => node.status === 'awaiting_confirmation').length
}

/** Tests and a host switch get a clean slate. */
export function resetDesignTrees(): void {
  cached.clear()
  emit()
}
