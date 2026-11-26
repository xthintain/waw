// 工程树页面用到的纯格式化helper（页面与右侧面板共用）。
import type { TreeSnapshotNode } from '../../stores/tree-types'
import { fsPathName, isWindowsFsPath } from '../../lib/fs-path'

/**
 * 同一项目根的判定：先去掉尾部分隔符；Windows 路径（盘符/UNC）再统一分隔符并
 * 忽略大小写 —— `D:\work\repo` 与 `d:/work/repo/` 是同一目录，不能当成两个项目。
 */
export function sameRoot(a: string, b: string): boolean {
  const normalize = (value: string): string => {
    const trimmed = value.trim()
    if (!trimmed) return '/'
    const windows = isWindowsFsPath(trimmed)
    let normalized = trimmed.replace(/[\\/]+$/, '')
    if (!normalized) normalized = trimmed.startsWith('\\') ? '\\' : '/'
    if (windows) normalized = normalized.replace(/\\/g, '/').toLowerCase()
    return normalized
  }
  return normalize(a) === normalize(b)
}

export function projectNameFromRoot(root: string): string {
  return fsPathName(root)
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
