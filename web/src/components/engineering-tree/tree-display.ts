// 工程树页面用到的纯格式化helper（页面与右侧面板共用）。
import type { TreeSnapshotNode } from '../../stores/tree-types'

export function sameRoot(a: string, b: string): boolean {
  const normalize = (value: string): string => value.replace(/[/\\]+$/, '') || '/'
  return normalize(a) === normalize(b)
}

export function projectNameFromRoot(root: string): string {
  const parts = root.split(/[/\\]/).filter(Boolean)
  return parts[parts.length - 1] ?? 'project'
}

export function shortHash(id: string): string {
  return id.replace(/^sha256:/, '').slice(0, 8)
}

export function timeLabel(ms: number): string {
  const diff = Date.now() - ms
  if (diff < 60_000) return '刚刚'
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86400_000) return `${Math.floor(diff / 3600_000)} 小时前`
  return `${Math.floor(diff / 86400_000)} 天前`
}

export function decorateNodes(
  raws: {
    commitId: string
    parentId?: string
    branch: string
    seq: number
    message: string
    timeMs: number
    kind?: string
    gitSha?: string
  }[],
): TreeSnapshotNode[] {
  return raws.map((n) => ({
    id: n.commitId,
    parentId: n.parentId || null,
    branch: n.branch,
    seq: n.seq,
    message: n.message,
    timeLabel: timeLabel(n.timeMs),
    timeMs: n.timeMs,
    kind: n.kind,
    gitSha: n.gitSha,
  }))
}
