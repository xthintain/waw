import { useMemo, useSyncExternalStore } from 'react'
import {
  getDesignTreeVersion,
  readDesignTreeFor,
  subscribeDesignTrees,
} from '../agent/design-tree-store'
import { openWorkshop } from '../agent/holographic-ui-store'
import { useDesktop } from '../store'

/**
 * Unboxed single-line execution-tree anchor above `.ask` (M3).
 *
 * Idle (no active tree) renders zero DOM. When any node waits for confirmation
 * (`awaiting_confirmation`), the anchor breathes at `0.60 → 0.18 → 0.60` in
 * `--warn` so pending decisions stay legible without pinning a side rail.
 */
export function DesignTreeAnchor() {
  const { session } = useDesktop()
  const version = useSyncExternalStore(
    subscribeDesignTrees,
    getDesignTreeVersion,
    getDesignTreeVersion,
  )
  const tree = useMemo(
    () => readDesignTreeFor(session.id),
    // `version` is the external store revision that invalidates `readDesignTreeFor`.
    [session.id, version],
  )

  if (!tree || tree.status === 'cleared') return null

  const total = tree.nodes.length
  const done = tree.nodes.filter(
    (node) => node.status === 'done' || node.status === 'skipped',
  ).length
  const awaiting = tree.nodes.filter((node) => node.status === 'awaiting_confirmation').length
  const label = tree.title.trim() || '执行树'

  return (
    <button
      type="button"
      className={`design-anchor${awaiting > 0 ? ' is-awaiting' : ''}`}
      data-awaiting={awaiting > 0 ? '1' : '0'}
      data-testid="design-tree-anchor"
      title={awaiting > 0 ? `${label} · ${awaiting} 项待确认，点击展开审阅` : `${label}，点击展开`}
      onClick={() => openWorkshop('design-tree')}
    >
      <span className="design-anchor-title">{label}</span>
      <span className="design-anchor-count">
        {done}/{total}
      </span>
      {awaiting > 0 ? <span className="design-anchor-awaiting">待确认 {awaiting}</span> : null}
    </button>
  )
}
