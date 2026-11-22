/**
 * The comparison tray pinned under the graph.
 *
 * It names the two ends and reports the totals. The detail rail shows the file
 * list; clicking another row replaces the right end.
 */
import { Icon } from '../../components/ui/Icon'

export type CompareState = {
  from: string
  to: string | null
  fromSeq: number
  toSeq: number | null
  files: number
  additions: number
  deletions: number
  loading: boolean
  error: string
}

export function NodeTreeCompareBar({
  compare,
  onClose,
}: {
  compare: CompareState
  onClose: () => void
}) {
  return (
    <div className="nodetree-compare-bar">
      <span className="nodetree-compare-pair">
        <b>#{compare.fromSeq}</b>
        <span aria-hidden>→</span>
        <b>{compare.toSeq === null ? '?' : `#${compare.toSeq}`}</b>
      </span>
      <span className="nodetree-compare-stat">
        {compare.loading
          ? '读取中…'
          : compare.error
            ? compare.error
            : `${compare.files} 文件 · +${compare.additions} −${compare.deletions}`}
      </span>
      <button
        type="button"
        className="nodetree-compare-close"
        aria-label="退出对比"
        onClick={onClose}
      >
        <Icon name="close" size={12} />
      </button>
    </div>
  )
}
