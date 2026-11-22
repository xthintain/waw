/**
 * Merge preview: base, source and target, the paths each side touches, and the
 * conflicts that stop an automatic merge.
 *
 * Nothing is written until the primary button. A conflicted plan can only
 * write markers; that leaves the working tree dirty and creates no node, so
 * the sheet says the merge did not complete rather than closing as if it had.
 */
import { Icon } from '../../components/ui/Icon'
import type { TuiTreeChangeFile, TuiTreeMergePlan } from '../../agent/tui-types'

export type MergeNodeRef = {
  id: string
  seq: number
  message: string
  branch: string
}

export type MergeSheetState = {
  open: boolean
  loading: boolean
  applying: boolean
  error: string
  source: MergeNodeRef | null
  target: MergeNodeRef | null
  base: MergeNodeRef | null
  plan: TuiTreeMergePlan | null
}

const RELATION_LABEL: Record<TuiTreeMergePlan['relation'], string> = {
  same: '相同',
  fast_forward: '快进',
  contained: '已包含',
  diverged: '三路合并',
  unrelated: '无共同基点',
}

const CONFLICT_REASON: Record<NonNullable<TuiTreeChangeFile['conflict']>, string> = {
  content: '两边都修改',
  binary: '二进制文件',
  delete_modify: '一方删除一方修改',
}

function shortId(id: string): string {
  return id.length > 14 ? `${id.slice(0, 12)}…` : id
}

export function NodeTreeMergeSheet({
  state,
  onClose,
  onApply,
  onMarkers,
}: {
  state: MergeSheetState
  onClose: () => void
  onApply: () => void
  onMarkers: () => void
}) {
  if (!state.open) return null
  const plan = state.plan
  const conflicts = (plan?.files ?? []).filter((file) => file.status === 'conflict')
  const settled = plan ? plan.relation === 'contained' || plan.relation === 'same' : false
  const blocked = Boolean(plan && plan.conflicts > 0)
  const canApply =
    Boolean(plan) && !settled && !blocked && !state.loading && !state.applying && !state.error

  return (
    <div
      className="nodetree-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget && !state.applying) onClose()
      }}
    >
      <div className="nodetree-sheet" role="dialog" aria-modal="true" aria-label="合并预演">
        <div className="nodetree-sheet-head">
          {plan ? (
            <span className={`nodetree-rel ${plan.relation}`}>{RELATION_LABEL[plan.relation]}</span>
          ) : null}
          <h2>
            {state.source ? `#${state.source.seq}` : '?'} →{' '}
            {state.target ? `#${state.target.seq}` : '?'}
          </h2>
          <button
            type="button"
            className="nodetree-sheet-close"
            aria-label="关闭"
            disabled={state.applying}
            onClick={onClose}
          >
            <Icon name="close" size={12} />
          </button>
        </div>
        <div className="nodetree-sheet-body">
          <div className="nodetree-chain">
            <div className="nodetree-chain-row base">
              <span className="nodetree-chain-tag">基点</span>
              <span className="nodetree-chain-id">{state.base ? `#${state.base.seq}` : '—'}</span>
              <span className="nodetree-chain-br">{state.base?.branch ?? ''}</span>
              <span className="nodetree-chain-msg">
                {state.base?.message ?? shortId(plan?.baseId ?? '')}
              </span>
            </div>
            <div className="nodetree-chain-row source">
              <span className="nodetree-chain-tag">源</span>
              <span className="nodetree-chain-id">
                {state.source ? `#${state.source.seq}` : '?'}
              </span>
              <span className="nodetree-chain-br">{state.source?.branch ?? ''}</span>
              <span className="nodetree-chain-msg">{state.source?.message ?? ''}</span>
            </div>
            <div className="nodetree-chain-row target">
              <span className="nodetree-chain-tag">目标</span>
              <span className="nodetree-chain-id">
                {state.target ? `#${state.target.seq}` : '?'}
              </span>
              <span className="nodetree-chain-br">{state.target?.branch ?? ''}</span>
              <span className="nodetree-chain-msg">{state.target?.message ?? ''}</span>
            </div>
          </div>
          {state.loading ? <p className="nodetree-sheet-note">读取中…</p> : null}
          {state.error ? <p className="nodetree-sheet-note error">{state.error}</p> : null}
          {plan && !state.loading ? (
            <>
              <div className="nodetree-sheet-summary">
                <span>{plan.files.length} 文件</span>
                <span className="plus">+{plan.additions}</span>
                <span className="minus">−{plan.deletions}</span>
                {plan.conflicts > 0 ? (
                  <span className="conflict">{plan.conflicts} 冲突</span>
                ) : null}
              </div>
              {conflicts.length > 0 ? (
                <ul className="nodetree-conflicts">
                  {conflicts.map((file) => (
                    <li key={file.path}>
                      <span className="nodetree-st m">!</span>
                      <span className="nodetree-path">{file.path}</span>
                      <span className="nodetree-conflict-reason">
                        {file.conflict ? CONFLICT_REASON[file.conflict] : '冲突'}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <ul className="nodetree-files">
                  {plan.files.slice(0, 6).map((file) => (
                    <li key={file.path}>
                      <span className="nodetree-file static">
                        <span
                          className={`nodetree-st ${file.status === 'added' ? 'a' : file.status === 'deleted' ? 'd' : 'm'}`}
                        >
                          {file.status === 'added' ? 'A' : file.status === 'deleted' ? 'D' : 'M'}
                        </span>
                        <span className="nodetree-path">{file.path}</span>
                        <span className="nodetree-num">
                          {file.additions ? `+${file.additions}` : ''}
                          {file.additions && file.deletions ? ' ' : ''}
                          {file.deletions ? `−${file.deletions}` : ''}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </>
          ) : null}
        </div>
        <div className="nodetree-sheet-foot">
          {settled ? (
            <button type="button" className="nodetree-btn primary" onClick={onClose}>
              关闭
            </button>
          ) : (
            <>
              <button
                type="button"
                className="nodetree-btn ghost"
                disabled={state.applying}
                onClick={onClose}
              >
                取消
              </button>
              {blocked ? (
                <button
                  type="button"
                  className="nodetree-btn"
                  disabled={state.applying || state.loading}
                  onClick={onMarkers}
                >
                  写入冲突标记
                </button>
              ) : null}
              <button
                type="button"
                className="nodetree-btn primary"
                disabled={!canApply}
                onClick={onApply}
              >
                {state.applying ? '合并中…' : '合并'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
