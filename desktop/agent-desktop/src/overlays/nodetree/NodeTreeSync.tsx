/**
 * The netdisk half of the node-tree detail: whether this project's timeline has
 * reached the remote, what is still queued, and the one action that is worth
 * taking in the current state.
 *
 * Uploads run in the kernel on their own; this panel only observes them. Pull
 * and binding are offered here because both change the tree this page shows —
 * settings keeps the account, not the project.
 */
import { useEffect, useState, useSyncExternalStore } from 'react'
import {
  bindProject,
  getNetdiskLocation,
  getNetdiskState,
  getNetdiskVersion,
  loadProjects,
  pullFromRemote,
  refreshNetdisk,
  subscribeNetdisk,
  syncNow,
  verifyRemote,
} from '../../agent/netdisk-store'
import type { TuiNetdiskStatus } from '../../agent/tui-types'
import { Icon } from '../../components/ui/Icon'
import { Tip } from '../../components/ui/Tip'
import { NetdiskProblemBlock } from '../../components/netdisk/NetdiskProblemBlock'
import { describeNetdiskProblem, syncProgress } from '../../lib/netdisk-problem'
import { REMOTE_LABEL, remoteBranchRows, remoteDigest } from '../../lib/tree-remote-status'
import type { SyncPhase, SyncVitals } from '../../lib/tree-vitals-status'

const SYNC_LABEL: Record<SyncPhase, string> = {
  queued: '正在同步',
  retrying: '等待重试',
  synced: '已同步',
  failed: '同步已停止',
  'signed-out': '未登录百度网盘',
  unbound: '尚未绑定远端项目',
  unknown: '状态未知',
  unsupported: '缺少同步组件',
}

type Props = {
  projectId: string
  location: string
  sync: SyncVitals
  status: TuiNetdiskStatus | null
  batchTotal: number
  now: number
  demo: boolean
  onChanged: () => void
}

export function NodeTreeSync({
  projectId,
  location,
  sync,
  status,
  batchTotal,
  now,
  demo,
  onChanged,
}: Props) {
  useSyncExternalStore(subscribeNetdisk, getNetdiskVersion, getNetdiskVersion)
  const netdisk = getNetdiskState()
  const target = { location, treeProjectId: projectId }
  const [pickerOpen, setPickerOpen] = useState(false)

  const sameProject = getNetdiskLocation() === location
  const report = sameProject ? netdisk.verifyReport : null
  const actionProblem =
    sameProject && netdisk.error
      ? describeNetdiskProblem({
          scope: netdisk.errorScope ?? 'status',
          error: netdisk.error,
          nowMs: now,
        })
      : null
  const queueProblem = status
    ? describeNetdiskProblem({
        scope: 'sync',
        diagnostic: status.sync?.syncDiagnostic,
        attempt: status.sync?.syncAttempt,
        nextRetryMs: status.sync?.syncNextRetryMs,
        commitId: status.sync?.syncCommitId,
        nowMs: now,
      })
    : null
  const bindProblem =
    sameProject && netdisk.bindError
      ? describeNetdiskProblem({ scope: 'bind', error: netdisk.bindError, nowMs: now })
      : null
  const showQueueProblem = queueProblem !== null && netdisk.errorScope !== 'sync'
  // A failed read carries no binding facts: saying 「未绑定」 then would be an
  // invention. Show the read failure instead, and let the rail poll again.
  const statusFailed = status !== null && status.ok !== true
  const statusProblem =
    statusFailed && status.message
      ? describeNetdiskProblem({ scope: 'status', error: status.message, nowMs: now })
      : null
  // A diagnostic means the last attempt failed; the queue is waiting, not
  // moving, even when the next retry is already due.
  const phase: SyncPhase = queueProblem && sync.phase === 'queued' ? 'retrying' : sync.phase
  const progress = syncProgress(sync.pending ?? 0, batchTotal)
  const showProgress = sync.bound || (sync.pending ?? 0) > 0
  const digest = remoteDigest(report)
  const remoteRows = remoteBranchRows(report)
  const pullable = Boolean(report) && digest.pullable
  const pullCount = report ? report.behind + report.diverged + report.remoteOnly : 0
  const busy = netdisk.busy
  const canOperate = !demo && busy === null
  const canVerify = canOperate && sync.bound && phase !== 'signed-out' && phase !== 'unsupported'
  const canSync = canOperate && sync.bound && phase !== 'queued'

  // Opening the detail is the user's cue to compare with the remote. The status
  // read inside refreshNetdisk also settles which project the stored report
  // belongs to before the compare runs.
  useEffect(() => {
    if (demo || !location.trim() || !sync.bound) return
    if (phase === 'signed-out' || phase === 'unsupported' || phase === 'unknown') return
    let cancelled = false
    void (async () => {
      await refreshNetdisk(location)
      if (cancelled) return
      await verifyRemote({ location, treeProjectId: projectId })
    })()
    return () => {
      cancelled = true
    }
  }, [demo, location, projectId, sync.bound, phase])

  const bindTo = async (remote: (typeof netdisk.remoteProjects)[number]) => {
    const ok = await bindProject({
      location,
      treeProjectId: projectId,
      ...(remote.projectId ? { projectId: remote.projectId } : { remoteRoot: remote.remoteRoot }),
      name: remote.name || remote.dirName,
    })
    if (!ok) return
    setPickerOpen(false)
    onChanged()
    await verifyRemote(target)
  }

  return (
    <section className="nodetree-sync" aria-label="网盘同步">
      {showProgress && !statusFailed ? (
        <div className="nodetree-sync-progress" data-phase={phase}>
          <div className="nodetree-sync-head">
            <span className="nodetree-sync-state">{SYNC_LABEL[phase]}</span>
            <span className="nodetree-sync-count">
              {progress.total > 0 ? `${progress.done}/${progress.total}` : ''}
            </span>
          </div>
          <div
            className="nodetree-progress"
            role="progressbar"
            aria-label="同步进度"
            aria-valuemin={0}
            aria-valuemax={Math.max(progress.total, 1)}
            aria-valuenow={progress.done}
          >
            <span className="nodetree-progress-fill" style={{ width: `${progress.pct}%` }} />
          </div>
        </div>
      ) : null}

      <div className="nodetree-sync-bind">
        <span className="nodetree-sync-bound">
          <i className="nodetree-sync-dot" data-on={sync.bound || undefined} aria-hidden />
          {statusFailed
            ? '远端状态不可用'
            : sync.bound
              ? `「${sync.projectName || '未命名项目'}」`
              : '未绑定远端项目'}
        </span>
        {sync.bound && status?.sync?.project?.projectId ? (
          <code className="nodetree-sync-id">{status.sync.project.projectId.slice(0, 8)}</code>
        ) : null}
        <button
          type="button"
          className="nodetree-sync-link"
          disabled={!canOperate}
          onClick={() => {
            const next = !pickerOpen
            setPickerOpen(next)
            if (next) void loadProjects(location)
          }}
        >
          {pickerOpen ? '收起' : '选择远端项目'}
        </button>
      </div>

      {pickerOpen ? (
        <ul className="nodetree-remote-picker" aria-label="远端项目">
          {netdisk.projectsLoading ? <li className="nodetree-remote-note">正在读取…</li> : null}
          {!netdisk.projectsLoading && netdisk.remoteProjects.length === 0 ? (
            <li className="nodetree-remote-note">网盘里还没有项目</li>
          ) : null}
          {netdisk.remoteProjects.map((remote) => (
            <li key={remote.remoteRoot}>
              <button
                type="button"
                className="nodetree-remote-item"
                disabled={!canOperate}
                onClick={() => void bindTo(remote)}
              >
                <span>{remote.name || remote.dirName}</span>
                <span className="nodetree-remote-meta">
                  {remote.projectId ? remote.projectId.slice(0, 8) : '旧仓库'}
                  {` · ${remote.branches.length} 个分支`}
                </span>
                {remote.bound ? <span className="nodetree-remote-tag">已绑定</span> : null}
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {sync.pending > 0 ? (
        <div className="nodetree-vitals-line">
          <span className="nodetree-vitals-stat" title={`待上传 ${sync.pending} 个快照`}>
            <Icon name="upload" size={11} />
            {sync.pending}
          </span>
          <span className="nodetree-vitals-dim">
            {sync.commitShort ? `commit ${sync.commitShort}` : ''}
            {sync.retryInMs > 0 ? ` · ${Math.ceil(sync.retryInMs / 1000)}s 后重试` : ''}
            {queueProblem ? ` · 第 ${Math.max(sync.attempt, 1)} 次尝试` : ''}
          </span>
        </div>
      ) : null}

      {sync.bound && !statusFailed ? (
        <div className="nodetree-remote">
          <div className="nodetree-vitals-line">
            <span className="nodetree-remote-summary">{digest.text}</span>
            {report ? <span className="nodetree-vitals-dim">{report.synced} 个已同步</span> : null}
          </div>
          {remoteRows.length > 0 ? (
            <ul className="nodetree-remote-list" aria-label="分支远端状态">
              {remoteRows.map((row) => (
                <li key={row.branch}>
                  <span className="nodetree-remote-branch">{row.branch}</span>
                  <b data-remote={row.state}>{REMOTE_LABEL[row.state]}</b>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {statusProblem ? <NetdiskProblemBlock problem={statusProblem} /> : null}
      {showQueueProblem && queueProblem ? <NetdiskProblemBlock problem={queueProblem} /> : null}
      {actionProblem ? <NetdiskProblemBlock problem={actionProblem} /> : null}
      {bindProblem ? <NetdiskProblemBlock problem={bindProblem} /> : null}

      <div className="nodetree-vitals-actions">
        <Tip label={busy === 'sync' ? '正在同步…' : '立即同步'}>
          <button
            type="button"
            className="nodetree-vitals-action"
            aria-label={busy === 'sync' ? '正在同步' : '立即同步'}
            disabled={!canSync}
            onClick={() => {
              void syncNow(target).then(onChanged)
            }}
          >
            <Icon name={busy === 'sync' ? 'retry' : 'upload'} size={12} />
          </button>
        </Tip>
        <Tip label={busy === 'verify' ? '正在检查远端…' : '检查远端'}>
          <button
            type="button"
            className="nodetree-vitals-action"
            aria-label="检查远端"
            disabled={!canVerify}
            onClick={() => void verifyRemote(target)}
          >
            <Icon name="retry" size={12} />
          </button>
        </Tip>
        {pullable && pullCount > 0 ? (
          <button
            type="button"
            className="nodetree-sync-pull"
            disabled={!canOperate}
            onClick={() => {
              void pullFromRemote(target).then(async () => {
                onChanged()
                await verifyRemote(target)
              })
            }}
          >
            {busy === 'pull' ? '拉取中…' : `拉取 ${pullCount} 个分支`}
          </button>
        ) : null}
      </div>
    </section>
  )
}
