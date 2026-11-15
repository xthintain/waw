import { useCallback, useEffect, useState } from 'react'
import { isTuiHostConnected, probeTuiHost, tuiFetchSchedules } from '../agent/tui-host-api'
import type { TuiSchedulerJob } from '../agent/tui-types'
import { formatCountdown, formatScheduleAt, repeatLabel } from '../lib/schedule-format'
import { useDesktop } from '../store'

const STATUS_LABEL: Record<TuiSchedulerJob['status'], string> = {
  scheduled: '等待中',
  fired: '已触发',
  cancelled: '已取消',
}

/**
 * 「定时任务」：模型给当前会话排的到点任务，只读列表。
 *
 * 排期由模型经 `cmd::scheduler` 发起，面板只轮询宿主的
 * `GET /schedules` 并原样渲染每一行——不预测宿主还没报告的状态。
 */
export function ScheduledTasks() {
  const { session } = useDesktop()
  const [jobs, setJobs] = useState<TuiSchedulerJob[] | null>(null)
  const [error, setError] = useState('')
  const [now, setNow] = useState(() => Date.now())
  const [showHistory, setShowHistory] = useState(false)

  const refresh = useCallback(async () => {
    const ok = isTuiHostConnected() || (await probeTuiHost())
    if (!ok) {
      setJobs(null)
      setError('TUI host 未连接（请先启动 pnpm --filter @waw/tui host）')
      return
    }
    const rows = await tuiFetchSchedules(session.id)
    if (rows === null) {
      setJobs(null)
      setError('scheduler 模块未启用，或 host 未响应 — 到「模块」打开 scheduler 后重试')
      return
    }
    setJobs(rows)
    setError('')
  }, [session.id])

  useEffect(() => {
    void refresh()
  }, [refresh])

  // Countdowns tick every second; the host is polled less often.
  useEffect(() => {
    const tick = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(tick)
  }, [])

  useEffect(() => {
    const poll = window.setInterval(() => void refresh(), 2_000)
    return () => window.clearInterval(poll)
  }, [refresh])

  const pending = (jobs ?? []).filter((job) => job.status === 'scheduled')
  const history = (jobs ?? []).filter((job) => job.status !== 'scheduled')

  return (
    <section className="sched-panel" data-testid="scheduled-tasks">
      <div className="sched-head">
        <div>
          <h3 className="tasks-subhead">定时任务</h3>
          <p className="tasks-note">
            模型给本会话排的到点任务。到点执行时若正在对话则排队；关掉应用后任务仍在，重启后未到期的继续计时，错过的补跑一次。
          </p>
        </div>
        <button type="button" className="btn ghost" onClick={() => void refresh()}>
          刷新
        </button>
      </div>

      {error ? <p className="tasks-error">{error}</p> : null}

      {jobs === null ? null : pending.length === 0 ? (
        <p className="tasks-empty">本会话没有等待触发的定时任务。</p>
      ) : (
        <div className="sched-list">
          {pending.map((job) => (
            <SchedRow key={job.id} job={job} now={now} />
          ))}
        </div>
      )}

      {history.length > 0 ? (
        <>
          <button
            type="button"
            className="sched-history-toggle"
            aria-expanded={showHistory}
            onClick={() => setShowHistory((open) => !open)}
          >
            {showHistory ? '收起历史' : `历史（${history.length}）`}
          </button>
          {showHistory ? (
            <div className="sched-list">
              {history.map((job) => (
                <SchedRow key={job.id} job={job} now={now} />
              ))}
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  )
}

function SchedRow({ job, now }: { job: TuiSchedulerJob; now: number }) {
  const at = job.status === 'scheduled' ? job.runAt : (job.firedAt ?? job.cancelledAt ?? job.runAt)
  const detail = job.status === 'scheduled' ? formatCountdown(job.runAt, now) : null
  const reason = job.lastError ?? job.note
  return (
    <article className="sched-row" data-status={job.status}>
      <span className="sched-status" data-status={job.status}>
        {STATUS_LABEL[job.status]}
      </span>
      <div className="sched-body">
        <span className="sched-task-text" title={job.task}>
          {job.task}
        </span>
        <span className="sched-meta">
          {formatScheduleAt(at, now)} · {repeatLabel(job.intervalMs)}
          {detail ? ` · ${detail}` : ''}
          {job.fireCount && job.fireCount > 1 ? ` · 已触发 ${job.fireCount} 次` : ''}
          {job.restored ? ' · 重启恢复' : ''}
        </span>
        {reason ? (
          <span className={job.lastError ? 'sched-note error' : 'sched-note'}>{reason}</span>
        ) : null}
      </div>
    </article>
  )
}
