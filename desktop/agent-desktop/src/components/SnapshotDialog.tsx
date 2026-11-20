/**
 * Snapshot the current project: files + the conversation on screen.
 *
 * The host writes both halves into one timeline node, so the dialog says so
 * plainly — and it warns about the two directories the first snapshot creates,
 * because they land inside the user's project.
 */
import { useState } from 'react'
import { getTreeDialogTarget, snapshotTree, treeState } from '../agent/tree-store'
import { tuiPatchSessionMeta } from '../agent/tui-host-api'
import { snapshotSessionPlan } from '../lib/snapshot-eligibility'
import { useDesktop } from '../store'

function defaultMessage(title: string): string {
  const when = new Date().toLocaleString('zh-CN', { hour12: false })
  return title.trim() ? `${when} · ${title.trim()}` : when
}

export function SnapshotDialog() {
  const { state, dispatch } = useDesktop()
  const target = getTreeDialogTarget()
  const session = state.sessions.find((item) => item.id === state.activeSessionId) ?? null
  const [message, setMessage] = useState(() => defaultMessage(session?.title ?? ''))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  if (!target || target.kind !== 'snapshot') return null
  const tree = treeState(target.projectId)
  const project = state.projects.find((item) => item.id === target.projectId) ?? null
  const plan = project
    ? snapshotSessionPlan(session, project, state.projects)
    : { ok: false as const, reason: '项目已不存在，时间线不可用。' }

  const close = () => dispatch({ type: 'dialog', dialog: null })

  const submit = async () => {
    if (!session || !plan.ok || busy) return
    setBusy(true)
    setError('')
    const reply = await snapshotTree(target.projectId, target.location, session.id, message)
    setBusy(false)
    if (!reply.ok) {
      setError(reply.message ?? '快照失败')
      return
    }
    // The host bound the conversation to this project's root; the sidebar must
    // follow, or the chat would keep showing under 默认项目 while its tools run
    // in the project directory.
    if (plan.adopt) {
      dispatch({ type: 'session-project', sessionId: session.id, projectId: target.projectId })
      void tuiPatchSessionMeta(session.id, { projectId: target.projectId })
    }
    close()
  }

  return (
    <>
      <h2 id="desk-dialog-title">创建快照</h2>
      <p className="form-hint">
        会把当前项目的文件和「{session?.title ?? '当前对话'}」一起存成一个时间线节点。
      </p>
      <label>
        快照信息
        <input
          value={message}
          autoFocus
          maxLength={200}
          placeholder="例如：重构前能跑的版本"
          onChange={(event) => setMessage(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void submit()
          }}
        />
      </label>
      {plan.ok && plan.adopt ? (
        <p className="form-hint">这段对话会一起归入本项目（它目前不在任何项目目录下）。</p>
      ) : null}
      {!plan.ok ? <p className="form-error">{plan.reason}</p> : null}
      {tree.nodes.length === 0 ? (
        <p className="form-hint">
          第一次快照会在项目里创建 <code>.bdynd/</code>（快照库），并可能在 <code>.git/hooks</code>{' '}
          里装一个提交记录钩子。
        </p>
      ) : null}
      {tree.busy ? <p className="form-hint">项目上有操作正在进行，完成后再试。</p> : null}
      {error ? <p className="form-error">{error}</p> : null}
      <div className="modal-actions">
        <button type="button" className="btn ghost" onClick={close} disabled={busy}>
          取消
        </button>
        <button
          type="button"
          className="btn solid"
          disabled={busy || !plan.ok || tree.busy || !message.trim()}
          onClick={() => void submit()}
        >
          {busy ? '快照中…' : '创建快照'}
        </button>
      </div>
    </>
  )
}
