/**
 * The inline diff drawer under a change list.
 *
 * The host returns per-path counts, not patch text, so the drawer is fed by a
 * client-side line diff (lib/text-diff.ts). Large or binary files fall back to
 * a note: showing a truncated comparison as if it were complete would be
 * worse than saying it is not available.
 */
import { Icon } from '../../components/ui/Icon'
import type { DiffLine } from '../../lib/text-diff'

export type DiffViewState = {
  path: string
  loading: boolean
  error: string
  note: string
  lines: DiffLine[]
}

export function NodeTreeDiffView({
  state,
  onClose,
}: {
  state: DiffViewState
  onClose: () => void
}) {
  return (
    <div className="nodetree-drawer">
      <div className="nodetree-drawer-head">
        <span className="nodetree-drawer-path" title={state.path}>
          {state.path}
        </span>
        <button
          type="button"
          className="nodetree-drawer-close"
          aria-label="收起对比"
          onClick={onClose}
        >
          <Icon name="close" size={11} />
        </button>
      </div>
      {state.loading ? <p className="nodetree-drawer-note">读取中…</p> : null}
      {state.error ? <p className="nodetree-drawer-note error">{state.error}</p> : null}
      {state.note ? <p className="nodetree-drawer-note">{state.note}</p> : null}
      {state.lines.length > 0 ? (
        <pre className="nodetree-drawer-body">
          {state.lines.map((line, index) => (
            <div key={index} className={`nodetree-dl ${line.kind}`}>
              <span className="nodetree-dl-sign">
                {line.kind === 'add' ? '+' : line.kind === 'delete' ? '−' : ''}
              </span>
              <span>{line.text || ' '}</span>
            </div>
          ))}
        </pre>
      ) : null}
    </div>
  )
}
