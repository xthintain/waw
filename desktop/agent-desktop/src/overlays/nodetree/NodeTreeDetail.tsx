/**
 * The docked detail half: what the selected node is, and the three things a
 * node can do — enter it, restore to it, or fork from it.
 *
 * Restoring replaces the whole working tree, so it asks once inline instead of
 * opening a dialog. Forking asks for a one-line message and stays on the page:
 * the new node belongs to this view, there is nowhere to navigate to.
 */
import { useState } from 'react'
import { Icon } from '../../components/ui/Icon'
import { Tip, TipGlyph } from '../../components/ui/Tip'
import type { NodeTreeRow, NodeTreeSourceNode } from '../../lib/node-tree-layout'

export type ForkResult = { ok: boolean; message?: string }

type DetailProps<T extends NodeTreeSourceNode> = {
  row: NodeTreeRow<T> | null
  busy: boolean
  /** Conversation that a fork would snapshot, when the project has one open. */
  forkSessionId: string | null
  onEnter: (row: NodeTreeRow<T>) => void
  onRestore: (row: NodeTreeRow<T>) => void
  onFork: (row: NodeTreeRow<T>, message: string) => Promise<ForkResult>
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
  onEnter,
  onRestore,
  onFork,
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

  const { node, isHead } = row
  const reset = () => {
    setConfirming(false)
    setForkOpen(false)
    setForkMessage('')
    setForkError('')
  }

  return (
    <aside className="nodetree-detail" key={node.id}>
      <header>
        <span className="nodetree-detail-seq">#{node.seq}</span>
        <h3>{node.message}</h3>
        {isHead ? (
          <Tip label="当前检出">
            <span className="nodetree-head-tag" aria-label="当前检出">
              <Icon name="git" size={10} />
            </span>
          </Tip>
        ) : null}
      </header>
      <dl>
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
        {node.forkedFrom ? (
          <>
            <dt>
              <TipGlyph label="分叉自" name="fork" />
            </dt>
            <dd>
              {node.forkedFrom.branch} · {node.forkedFrom.id.slice(0, 8)}
            </dd>
          </>
        ) : null}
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
      </div>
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
      {!node.restorable ? (
        <p className="nodetree-hint">这个节点没有可恢复的文件清单，只能进入它的对话。</p>
      ) : null}
    </aside>
  )
}
