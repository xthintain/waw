// 裸 `/loop` 打开的本会话定时任务面板（`cmd::scheduler` 的进程内登记项）。
// 只读列表 + 取消；新增任务仍由模型经 cmd::scheduler 写入。
import { useCallback, useEffect, useState } from 'react'
import type { SessionSchedule } from '@waw/shared-types'
import { Modal } from '../models/ModelHubUi'
import { sessionsApi, formatApiError } from '../../services/api'
import { createLogger } from '../../shared/logger'
import { describeRunAt, formatInterval } from '../../lib/schedule-format'

const log = createLogger('SchedulesPanel')

export function SchedulesPanel({
  sessionId,
  onClose,
}: {
  /** 当前会话；`new` 或空 → 还没有可登记的会话，直接显示空态 */
  sessionId: string | null
  onClose: () => void
}) {
  const queryable = Boolean(sessionId && sessionId !== 'new')
  const [schedules, setSchedules] = useState<SessionSchedule[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [cancelling, setCancelling] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!queryable || !sessionId) {
      setSchedules([])
      return
    }
    setLoading(true)
    setError(null)
    try {
      const res = await sessionsApi.listSchedules(sessionId)
      setSchedules(res.schedules ?? [])
      log.info('loaded', { sessionId, count: res.schedules?.length ?? 0 })
    } catch (e) {
      setError(formatApiError(e))
      log.error('load failed', {
        sessionId,
        err: e instanceof Error ? e.message : String(e),
      })
    } finally {
      setLoading(false)
    }
  }, [queryable, sessionId])

  useEffect(() => {
    void load()
  }, [load])

  const cancel = useCallback(
    async (job: SessionSchedule) => {
      if (!sessionId) return
      setCancelling(job.id)
      setError(null)
      try {
        await sessionsApi.cancelSchedule(sessionId, job.id)
        setSchedules((prev) => (prev ?? []).filter((s) => s.id !== job.id))
        log.info('cancelled', { sessionId, jobId: job.id })
      } catch (e) {
        setError(formatApiError(e))
        log.error('cancel failed', {
          jobId: job.id,
          err: e instanceof Error ? e.message : String(e),
        })
      } finally {
        setCancelling(null)
      }
    },
    [sessionId],
  )

  return (
    <Modal
      title="定时任务"
      subtitle="本会话的 /loop 任务。任务只登记在服务端进程内，服务重启后清空。"
      onClose={onClose}
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-60"
            onClick={() => void load()}
            disabled={loading || !queryable}
          >
            {loading ? '刷新中…' : '刷新'}
          </button>
          <button
            type="button"
            className="rounded-lg bg-sky-600 px-3 py-2 text-sm font-medium text-white hover:bg-sky-700"
            onClick={onClose}
          >
            关闭
          </button>
        </div>
      }
    >
      <div className="space-y-3 text-sm text-gray-800">
        {error ? (
          <p className="rounded-lg bg-red-50 px-3 py-2 text-red-800">加载失败：{error}</p>
        ) : null}
        {!queryable ? (
          <p className="text-gray-500">当前还没有会话。发送一条消息建立会话后，再登记定时任务。</p>
        ) : schedules === null ? (
          <p className="text-gray-500">加载中…</p>
        ) : schedules.length === 0 ? (
          <p className="text-gray-500">
            暂无定时任务。用 <code className="font-mono">/loop 30m &lt;任务&gt;</code> 让 agent
            登记周期任务。
          </p>
        ) : (
          <ul className="space-y-2" aria-label="定时任务列表">
            {schedules.map((job) => (
              <ScheduleRow
                key={job.id}
                job={job}
                cancelling={cancelling === job.id}
                onCancel={() => void cancel(job)}
              />
            ))}
          </ul>
        )}
        <p className="text-xs text-gray-500">
          取消只停止以后触发；已经进入本轮对话的任务不受影响。
        </p>
      </div>
    </Modal>
  )
}

function ScheduleRow({
  job,
  cancelling,
  onCancel,
}: {
  job: SessionSchedule
  cancelling: boolean
  onCancel: () => void
}) {
  const timing = describeRunAt(job.runAt)
  const interval = formatInterval(job.intervalMs)
  return (
    <li className="rounded-xl border border-[var(--color-line)] bg-white px-3 py-2.5">
      <div className="flex items-start justify-between gap-3">
        <p className="whitespace-pre-wrap break-words font-medium text-gray-900">{job.task}</p>
        <button
          type="button"
          className="shrink-0 rounded-lg border border-red-200 bg-white px-2.5 py-1 text-xs text-red-700 hover:bg-red-50 disabled:opacity-60"
          onClick={onCancel}
          disabled={cancelling}
          aria-label={`取消定时任务：${job.task.slice(0, 40)}`}
        >
          {cancelling ? '取消中…' : '取消'}
        </button>
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-gray-500">
        <span
          className={
            timing.overdue
              ? 'rounded-full bg-amber-100 px-2 py-0.5 text-amber-800'
              : 'rounded-full bg-slate-100 px-2 py-0.5 text-slate-600'
          }
        >
          下次 {timing.relative}
        </span>
        <span title={job.runAt}>{timing.absolute}</span>
        {interval ? (
          <span className="rounded-full bg-sky-50 px-2 py-0.5 text-sky-700">{interval}</span>
        ) : (
          <span className="rounded-full bg-gray-100 px-2 py-0.5 text-gray-600">一次性</span>
        )}
        <span className="font-mono text-[11px] text-gray-400" title="任务 id">
          {job.id}
        </span>
      </div>
    </li>
  )
}
