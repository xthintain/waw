/**
 * The docked detail rail: what the selected node is, the files it changed,
 * the conversation it owns, and the actions that move the working tree.
 *
 * Restoring replaces the whole working tree, so it asks once inline. Forking
 * asks for a one-line message and stays on the page. Merge and compare open
 * their own surfaces; this rail only starts them.
 */
import { useState } from 'react'
import type { TuiTreeChangeFile } from '../../agent/tui-types'
import { Icon } from '../../components/ui/Icon'
import { Tip, TipGlyph } from '../../components/ui/Tip'
import type { NodeTreeRow, NodeTreeSourceNode } from '../../lib/node-tree-layout'
import { ChangeFileList, NodeTreeChanges, type ChangesState } from './NodeTreeChanges'
import { NodeTreeDiffView, type DiffViewState } from './NodeTreeDiffView'

export type ForkResult = { ok: boolean; message?: string }

type DetailProps<T extends NodeTreeSourceNode> = {
  row: NodeTreeRow<T> | null
  busy: boolean
  /** Conversation that a fork would snapshot, when the project has one open. */
  forkSessionId: string | null
  changes: ChangesState
  /** Nodes referenced by this node's merge sources. */
  mergeParents: Array<{ id: string; seq: number; message: string }>
  /** Marker conflicts left on this node by a marker merge. */
  conflicts: string[]
  diff: DiffViewState | null
  onEnter: (row: NodeTreeRow<T>) => void
  onRestore: (row: NodeTreeRow<T>) => void
  onFork: (row: NodeTreeRow<T>, message: string) => Promise<ForkResult>
  onOpenFile: (file: TuiTreeChangeFile) => void
  onCloseDiff: () => void
  onJump: (nodeId: string) => void
  onMerge: (row: NodeTreeRow<T>) => void
  onCompare: (row: NodeTreeRow<T>) => void
}

function when(ms: number): string {
  return new Date(ms).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function NodeTreeDetail<T extends NodeTreeSourceNode>({
  row,
  busy,
  forkSessionId,
  changes,
  mergeParents,
  conflicts,
  diff,
  onEnter,
  onRestore,
  onFork,
  onOpenFile,
  onCloseDiff,
  onJump,
  onMerge,
  onCompare,
}: DetailProps<T>) {
  const [confirming, setConfirming] = useState(false)
  const [forkOpen, setForkOpen] = useState(false)
  const [forkMessage, setForkMessage] = useState('')
  const [forkError, setForkError] = useState('')
  const [forking, setForking] = useState(false)

  if (!row) {
    return (
      <aside className="nodetree-detail empty">
        <p>选中一个节点查看它的分支、对话和可做的操作。</p>
      </aside>
    )
  }

  const { node, isHead, isMerge } = row
  const reset = () => {
    setConfirming(false)
    setForkOpen(false)
    setForkMessage('')
    setForkError('')
  }

  return (
    <aside className="nodetree-detail" key={node.id}>
      <header className="nodetree-detail-head">
        <div className="nodetree-detail-title">
          <span className="nodetree-detail-seq">#{node.seq}</span>
          <h3>{node.message}</h3>
          {isMerge ? <span className="nodetree-merge-tag">合并</span> : null}
          {isHead ? (
            <Tip label="当前检出">
              <span className="nodetree-head-tag" aria-label="当前检出">
                <Icon name="git" size={10} />
              </span>
            </Tip>
          ) : null}
        </div>
        <dl className="nodetree-facts">
          <dt>
            <TipGlyph label="分支" name="branch" />
          </dt>
          <dd>
            <span className="nodetree-branch">{node.branch}</span>
          </dd>
          <dt>
            <TipGlyph label="时间" name="clock" />
          </dt>
          <dd>{when(node.timeMs)}</dd>
          {node.gitSha ? (
            <>
              <dt>
                <TipGlyph label="Git" name="git" />
              </dt>
              <dd className="nodetree-sha">{node.gitSha.slice(0, 12)}</dd>
            </>
          ) : null}
          <dt>
            <TipGlyph label="对话" name="chat" />
          </dt>
          <dd>{node.sessionId ? node.sessionId.slice(0, 8) : '没有绑定对话'}</dd>
        </dl>
      </header>

      <div className="nodetree-detail-scroll">
        <NodeTreeChanges changes={changes} selectedPath={diff?.path ?? null} onOpen={onOpenFile} />
        {diff ? <NodeTreeDiffView state={diff} onClose={onCloseDiff} /> : null}

        <section className="nodetree-section">
          <div className="nodetree-sec-head">
            <h4>对话</h4>
            <span className="nodetree-stat">{node.sessionId ? '1' : '—'}</span>
          </div>
          <div className="nodetree-conv">
            <span className="nodetree-conv-id">{node.sessionId ?? '这个节点没有绑定对话'}</span>
          </div>
        </section>

        {mergeParents.length > 0 ? (
          <section className="nodetree-section">
            <div className="nodetree-sec-head">
              <h4>合并自</h4>
            </div>
            <ul className="nodetree-merge-parents">
              {mergeParents.map((parent) => (
                <li key={parent.id}>
                  <button
                    type="button"
                    className="nodetree-merge-from"
                    onClick={() => onJump(parent.id)}
                  >
                    <span className="nodetree-merge-from-seq">#{parent.seq}</span>
                    <span className="nodetree-merge-from-msg">{parent.message}</span>
                    <Icon name="rewind" size={11} />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {conflicts.length > 0 ? (
          <section className="nodetree-section">
            <div className="nodetree-sec-head">
              <h4>冲突</h4>
              <span className="nodetree-stat conflict">{conflicts.length} 文件</span>
            </div>
            <ul className="nodetree-files">
              {conflicts.map((path) => (
                <li key={path}>
                  <span className="nodetree-file conflict static">
                    <span className="nodetree-st m">!</span>
                    <span className="nodetree-path">{path}</span>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {confirming ? (
          <p className="nodetree-hint">回溯会把这个节点之后的文件改动整体替换掉，只切对话不会。</p>
        ) : null}
        {forkOpen ? (
          <form
            className="nodetree-fork"
            onSubmit={(event) => {
              event.preventDefault()
              const message = forkMessage.trim()
              if (!message || forking) return
              setForking(true)
              setForkError('')
              void onFork(row, message).then((result) => {
                setForking(false)
                if (!result.ok) {
                  setForkError(result.message ?? '分叉失败')
                  return
                }
                setForkOpen(false)
                setForkMessage('')
              })
            }}
          >
            <label>
              说明
              <input
                value={forkMessage}
                disabled={forking}
                autoFocus
                placeholder="这条分支要做什么"
                onChange={(event) => setForkMessage(event.target.value)}
              />
            </label>
            {forkError ? <p className="form-error">{forkError}</p> : null}
            <div className="nodetree-fork-actions">
              <Tip label="取消">
                <button
                  type="button"
                  className="btn ghost nodetree-glyph-btn"
                  aria-label="取消"
                  disabled={forking}
                  onClick={() => {
                    setForkOpen(false)
                    setForkMessage('')
                    setForkError('')
                  }}
                >
                  <Icon name="close" size={12} />
                </button>
              </Tip>
              <Tip label={forking ? '正在分叉…' : '创建分叉'}>
                <button
                  type="submit"
                  className="btn solid nodetree-glyph-btn"
                  aria-label={forking ? '正在分叉' : '创建分叉'}
                  disabled={forking || !forkMessage.trim()}
                >
                  <Icon name={forking ? 'retry' : 'fork'} size={12} />
                </button>
              </Tip>
            </div>
          </form>
        ) : null}
        {!node.restorable ? <p className="nodetree-hint">这个节点没有可恢复的文件清单。</p> : null}
      </div>

      <div className="nodetree-actions">
        {isHead ? (
          <Tip label="进入专注">
            <button
              type="button"
              className="btn solid nodetree-glyph-btn"
              aria-label="进入专注"
              disabled={busy || (!node.restorable && !node.sessionId)}
              onClick={() => onEnter(row)}
            >
              <Icon name="focus" size={12} />
            </button>
          </Tip>
        ) : null}
        {!isHead ? (
          confirming ? (
            <span className="nodetree-confirm" role="group" aria-label="确认回溯">
              <Tip label="取消">
                <button
                  type="button"
                  className="btn ghost nodetree-glyph-btn"
                  aria-label="取消"
                  disabled={busy}
                  onClick={() => {
                    reset()
                  }}
                >
                  <Icon name="close" size={12} />
                </button>
              </Tip>
              <Tip label="回溯并进入">
                <button
                  type="button"
                  className="btn solid nodetree-danger nodetree-glyph-btn"
                  aria-label="回溯并进入"
                  disabled={busy || !node.restorable}
                  onClick={() => {
                    reset()
                    onRestore(row)
                  }}
                >
                  <Icon name="rewind" size={12} />
                </button>
              </Tip>
            </span>
          ) : (
            <Tip label="回溯到此节点 · 整体替换项目文件">
              <button
                type="button"
                className="btn ghost nodetree-glyph-btn"
                aria-label="回溯到此节点"
                disabled={busy || !node.restorable}
                onClick={() => setConfirming(true)}
              >
                <Icon name="rewind" size={12} />
              </button>
            </Tip>
          )
        ) : null}
        <Tip label={forkSessionId ? '从此节点分叉' : '先打开这个项目的一条对话'}>
          <button
            type="button"
            className="btn ghost nodetree-glyph-btn"
            aria-label="从此节点分叉"
            disabled={busy || !forkSessionId}
            onClick={() => {
              reset()
              setForkOpen(true)
            }}
          >
            <Icon name="fork" size={12} />
          </button>
        </Tip>
        {!isHead ? (
          <Tip label="合并到当前节点">
            <button
              type="button"
              className="btn ghost nodetree-glyph-btn"
              aria-label="合并到当前节点"
              disabled={busy}
              onClick={() => onMerge(row)}
            >
              <Icon name="merge" size={12} />
            </button>
          </Tip>
        ) : null}
        <Tip label="对比">
          <button
            type="button"
            className="btn ghost nodetree-glyph-btn"
            aria-label="对比"
            onClick={() => onCompare(row)}
          >
            <Icon name="compare" size={12} />
          </button>
        </Tip>
      </div>
    </aside>
  )
}

/** The detail rail while two nodes are compared. */
export function NodeTreeCompareDetail({
  from,
  to,
  changes,
  diff,
  onOpenFile,
  onCloseDiff,
  onClose,
}: {
  from: { seq: number; message: string; branch: string }
  to: { seq: number; message: string; branch: string } | null
  changes: ChangesState
  diff: DiffViewState | null
  onOpenFile: (file: TuiTreeChangeFile) => void
  onCloseDiff: () => void
  onClose: () => void
}) {
  return (
    <aside className="nodetree-detail">
      <header className="nodetree-detail-head">
        <div className="nodetree-detail-title">
          <span className="nodetree-detail-seq">对比</span>
          <h3>
            #{from.seq} → {to ? `#${to.seq}` : '?'}
          </h3>
        </div>
        <dl className="nodetree-facts">
          <dt>
            <TipGlyph label="分支" name="branch" />
          </dt>
          <dd>
            {from.branch}
            {to ? ` → ${to.branch}` : ''}
          </dd>
          <dt>
            <TipGlyph label="文件" name="timeline" />
          </dt>
          <dd>{changes.files.length}</dd>
        </dl>
      </header>
      <div className="nodetree-detail-scroll">
        <section className="nodetree-section">
          <div className="nodetree-sec-head">
            <h4>文件</h4>
            <span className="nodetree-stat">
              <b className="plus">+{changes.additions}</b>{' '}
              <b className="minus">−{changes.deletions}</b>
            </span>
          </div>
          {changes.loading ? <p className="nodetree-muted">读取中…</p> : null}
          {changes.error ? <p className="nodetree-error-inline">{changes.error}</p> : null}
          {!changes.loading && !changes.error && changes.files.length === 0 ? (
            <p className="nodetree-muted">两个节点没有差异</p>
          ) : null}
          <ChangeFileList
            files={changes.files}
            selectedPath={diff?.path ?? null}
            onOpen={onOpenFile}
          />
        </section>
        {diff ? <NodeTreeDiffView state={diff} onClose={onCloseDiff} /> : null}
      </div>
      <div className="nodetree-actions">
        <Tip label="退出对比">
          <button
            type="button"
            className="btn ghost nodetree-glyph-btn"
            aria-label="退出对比"
            onClick={onClose}
          >
            <Icon name="close" size={12} />
          </button>
        </Tip>
      </div>
    </aside>
  )
}
