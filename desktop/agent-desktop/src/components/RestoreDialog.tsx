/**
 * Put a project back to one snapshotted moment.
 *
 * A restore is whole-tree, not a merge: a file created after the snapshot is
 * gone afterwards. The dialog says that before the button, because the host
 * cannot offer an undo — the previous files are replaced, not kept.
 *
 * The conversation comes back with the files. When the node had none (or the
 * web agent wrote it), the host opens an empty conversation for that node
 * instead of borrowing another one, and the dialog reports which happened.
 */
import { useState } from 'react'
import { getTreeDialogTarget, restoreTree, treeState } from '../agent/tree-store'
import { emptySession } from '../fixtures'
import { formatExactWhen } from '../sidebar/arrange'
import { useDesktop } from '../store'

export function RestoreDialog() {
  const { state, dispatch } = useDesktop()
  const target = getTreeDialogTarget()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  if (!target || target.kind !== 'restore') return null
  const { node, projectId, location } = target
  const tree = treeState(projectId)
  const close = () => dispatch({ type: 'dialog', dialog: null })

  const submit = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    const reply = await restoreTree(projectId, location, node.id)
    setBusy(false)
    if (!reply.ok) {
      setError(reply.message ?? '回溯失败')
      return
    }
    const sessionId = reply.sessionId
    if (sessionId) {
      const existing = state.sessions.some((item) => item.id === sessionId)
      if (existing) {
        // The transcript on screen is the pre-restore copy of this same chat;
        // mark it stale so the body is read from disk again.
        dispatch({ type: 'reload-session', sessionId })
      } else {
        dispatch({
          type: 'add-session',
          session: {
            ...emptySession(projectId, node.message || '回溯的对话', sessionId),
            bodyLoaded: false,
          },
        })
      }
      dispatch({ type: 'select-session', id: sessionId })
    }
    close()
  }

  return (
    <>
      <h2 id="desk-dialog-title">回溯到此快照</h2>
      <dl className="tree-restore-facts">
        <dt>节点</dt>
        <dd>
          #{node.seq} · {node.message}
        </dd>
        <dt>时间</dt>
        <dd>{formatExactWhen(node.timeMs)}</dd>
        <dt>分支</dt>
        <dd>{node.branch}</dd>
      </dl>
      <p className="form-hint">
        项目文件会整体替换成这个快照：快照之后新建或改过的文件会消失。对话也会切到这个节点保存的那一份，当前未快照的内容不保留。
      </p>
      {!node.restorable ? <p className="form-error">这个节点没有可恢复的文件清单。</p> : null}
      {tree.busy ? <p className="form-hint">项目上有操作正在进行，完成后再试。</p> : null}
      {error ? <p className="form-error">{error}</p> : null}
      <div className="modal-actions">
        <button type="button" className="btn ghost" onClick={close} disabled={busy}>
          取消
        </button>
        <button
          type="button"
          className="btn solid"
          disabled={busy || tree.busy || !node.restorable}
          onClick={() => void submit()}
        >
          {busy ? '回溯中…' : '回溯'}
        </button>
      </div>
    </>
  )
}
