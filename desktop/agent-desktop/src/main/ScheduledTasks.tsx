import { useCallback, useEffect, useState } from 'react'
import {
  isTuiHostConnected,
  probeTuiHost,
  tuiCancelSchedule,
  tuiCreateSchedule,
  tuiFetchSchedules,
} from '../agent/tui-bridge'
import type { TuiSchedulerJob } from '../agent/tui-types'
import {
  formatCountdown,
  formatScheduleAt,
  REPEAT_OPTIONS,
  repeatLabel,
  toDateTimeLocal,
} from '../lib/schedule-format'
import { useDesktop } from '../store'

const STATUS_LABEL: Record<TuiSchedulerJob['status'], string> = {
  scheduled: '等待中',
  fired: '已触发',
  cancelled: '已取消',
}

const MINUTE = 60_000

/**
 * 「定时任务」：给当前会话排一个到点要执行的任务。
 *
 * 与上面工作流任务的区别是「谁先动」：工作流是现在跑、跑完叫醒模型；这里是
 * 模型先不动，到时间由宿主的 `scheduler` 模块唤醒本会话。任务属于本会话——
 * 到点唤醒的是创建它的对话，不是面板打开时正在看的那一个。
 *
 * The schedule is the host's record, so every row renders `SchedulerJob`
 * verbatim; the panel only polls (`GET /schedules`) and never predicts a state
 * the host has not reported.
 */
export function ScheduledTasks() {
  const { session } = useDesktop()
  const [jobs, setJobs] = useState<TuiSchedulerJob[] | null>(null)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  const [task, setTask] = useState('')
  const [mode, setMode] = useState<'time' | 'delay'>('time')
  const [when, setWhen] = useState(() => toDateTimeLocal(Date.now() + 5 * MINUTE))
  const [delayValue, setDelayValue] = useState('30')
  const [delayUnit, setDelayUnit] = useState<'minute' | 'hour'>('minute')
  const [repeat, setRepeat] = useState<(typeof REPEAT_OPTIONS)[number]['id']>('once')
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

  const submit = async () => {
    const text = task.trim()
    if (!text) {
      setError('请先填写到点要执行的任务')
      return
    }
    const at =
      mode === 'time'
        ? new Date(when).getTime()
        : Date.now() + Number(delayValue || 0) * (delayUnit === 'hour' ? 3_600_000 : MINUTE)
    if (!Number.isFinite(at)) {
      setError('时间格式不正确')
      return
    }
    if (at <= Date.now() + 1_000) {
      setError('触发时间必须晚于现在')
      return
    }
    const option = REPEAT_OPTIONS.find((item) => item.id === repeat)
    setBusy(true)
    setError('')
    setNote('')
    try {
      const result = await tuiCreateSchedule({
        task: text,
        runAt: at,
        ...(option && option.intervalMs > 0 ? { intervalMs: option.intervalMs } : {}),
        sessionId: session.id,
      })
      if (!result.ok || !result.job) {
        setError(`添加失败：${result.message ?? '未知错误'}`)
        return
      }
      setTask('')
      setNote(
        `已登记：${formatScheduleAt(result.job.runAt, Date.now())}${option && option.intervalMs > 0 ? `，${repeatLabel(option.intervalMs)}` : ''}。到点会在本会话执行；若届时正在对话，则排队等这一轮结束。`,
      )
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  const cancel = async (job: TuiSchedulerJob) => {
    setBusy(true)
    setError('')
    setNote('')
    try {
      const result = await tuiCancelSchedule(job.id)
      if (!result.ok) {
        setError(`取消失败：${result.message ?? '未知错误'}`)
        return
      }
      if (!result.removed) setNote('该任务已经触发或取消过，列表已刷新。')
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="sched-panel" data-testid="scheduled-tasks">
      <div className="sched-head">
        <div>
          <h3 className="tasks-subhead">定时任务</h3>
          <p className="tasks-note">
            到点自动唤醒本会话执行任务；届时有对话在跑则排队，不覆盖当前这一轮。桌面端会落盘保存：关掉应用后任务仍在，重启后未到期的继续计时，错过的补跑一次。
          </p>
        </div>
        <button type="button" className="btn ghost" onClick={() => void refresh()}>
          刷新
        </button>
      </div>

      <div className="sched-form">
        <label className="sched-field sched-task">
          <span>任务</span>
          <input
            value={task}
            placeholder="例如：检查刚才的构建结果，失败就修到通过"
            onChange={(event) => setTask(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void submit()
            }}
          />
        </label>
        <div className="sched-field">
          <span>时间</span>
          <div className="sched-time">
            <div className="tasks-segmented" role="group" aria-label="时间方式">
              <button
                type="button"
                className={mode === 'time' ? 'on' : undefined}
                onClick={() => setMode('time')}
              >
                指定时间
              </button>
              <button
                type="button"
                className={mode === 'delay' ? 'on' : undefined}
                onClick={() => setMode('delay')}
              >
                延时
              </button>
            </div>
            {mode === 'time' ? (
              <input
                type="datetime-local"
                value={when}
                aria-label="触发时间"
                onChange={(event) => setWhen(event.target.value)}
              />
            ) : (
              <>
                <input
                  type="number"
                  min={1}
                  value={delayValue}
                  aria-label="延时数值"
                  onChange={(event) => setDelayValue(event.target.value)}
                />
                <select
                  value={delayUnit}
                  aria-label="延时单位"
                  onChange={(event) => setDelayUnit(event.target.value as 'minute' | 'hour')}
                >
                  <option value="minute">分钟后</option>
                  <option value="hour">小时后</option>
                </select>
              </>
            )}
          </div>
        </div>
        <label className="sched-field">
          <span>重复</span>
          <select
            value={repeat}
            onChange={(event) => setRepeat(event.target.value as typeof repeat)}
          >
            {REPEAT_OPTIONS.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="btn solid" disabled={busy} onClick={() => void submit()}>
          {busy ? '处理中…' : '添加定时任务'}
        </button>
      </div>

      {error ? <p className="tasks-error">{error}</p> : null}
      {note ? <p className="tasks-info">{note}</p> : null}

      {jobs === null ? null : pending.length === 0 ? (
        <p className="tasks-empty">本会话没有等待触发的定时任务。</p>
      ) : (
        <div className="sched-list">
          {pending.map((job) => (
            <SchedRow
              key={job.id}
              job={job}
              now={now}
              busy={busy}
              onCancel={() => void cancel(job)}
            />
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
                <SchedRow key={job.id} job={job} now={now} busy={busy} />
              ))}
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  )
}

function SchedRow({
  job,
  now,
  busy,
  onCancel,
}: {
  job: TuiSchedulerJob
  now: number
  busy: boolean
  onCancel?: () => void
}) {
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
      {onCancel ? (
        <button type="button" className="btn ghost sched-cancel" disabled={busy} onClick={onCancel}>
          取消
        </button>
      ) : null}
    </article>
  )
}
