// scheduler 定时器服务：内存定时器表（Map<id, {userId, sessionId, task, runAt, interval?}>）。
// schedule / cancel / list / onModuleDestroy（清 timer）。到点回调委托给 AgentGateway（经 onTick 注册）。
// 重启语义：agent-service 进程内的定时器随进程结束而停止，不落库、不重启（纯内存）。
// 到点若目标会话已有活跃 run：由 gateway 入队 ActionQueue（排队插队、绝不覆盖），等当前 run 轮次消费。
import { Injectable, type OnModuleDestroy } from '@nestjs/common'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('scheduler', 'sys', 'basic')

export interface SchedulerJob {
  id: string
  userId: string
  sessionId: string
  /** 到点后经 gateway 直接唤醒对话执行的目标任务（不经过用户气泡） */
  task: string
  runAt: number
  /** 重复间隔 ms（可选；缺省一次性） */
  intervalMs?: number
  createdAt: number
}

export interface SchedulerTickPayload {
  job: SchedulerJob
}

export type SchedulerTickCallback = (payload: SchedulerTickPayload) => void

@Injectable()
export class SchedulerService implements OnModuleDestroy {
  private readonly jobs = new Map<string, SchedulerJob>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly nextIds = new Map<string, number>()
  /** 到点回调（gateway 注册：入队或直接起新 run 唤醒对话） */
  private onTick: SchedulerTickCallback | null = null

  setTickCallback(fn: SchedulerTickCallback | null): void {
    this.onTick = fn
    log.info({ hasCallback: !!fn }, 'scheduler.setTickCallback')
  }

  /** 登记一次性/重复定时任务。id 可自定义；缺省按 session 自增。 */
  schedule(opts: {
    id?: string
    userId: string
    sessionId: string
    task: string
    runAt: number
    intervalMs?: number
  }): SchedulerJob {
    const sessionCount = (this.nextIds.get(opts.sessionId) ?? 0) + 1
    this.nextIds.set(opts.sessionId, sessionCount)
    const id = opts.id?.trim() || `job-${opts.sessionId}-${sessionCount}`
    if (this.jobs.has(id)) {
      throw new Error(`scheduler: job ${id} already exists (use cancel first)`)
    }
    const job: SchedulerJob = {
      id,
      userId: opts.userId,
      sessionId: opts.sessionId,
      task: opts.task,
      runAt: opts.runAt,
      intervalMs: opts.intervalMs,
      createdAt: Date.now(),
    }
    this.jobs.set(id, job)
    this.arm(job)
    log.info(
      { id, sessionId: opts.sessionId, runAt: job.runAt, intervalMs: job.intervalMs },
      'scheduler.schedule',
    )
    return job
  }

  cancel(id: string): boolean {
    const timer = this.timers.get(id)
    if (timer) {
      clearTimeout(timer)
      this.timers.delete(id)
    }
    const existed = this.jobs.delete(id)
    if (existed) log.info({ id }, 'scheduler.cancel')
    return existed
  }

  list(): SchedulerJob[] {
    return [...this.jobs.values()]
  }

  /** 到点：清定时器 → 触发回调（一次任务删除自身；重复任务按 interval 重新武装） */
  private fire(job: SchedulerJob): void {
    this.timers.delete(job.id)
    if (this.onTick) {
      try {
        this.onTick({ job })
      } catch (err) {
        log.warn(
          { id: job.id, err: err instanceof Error ? err.message : String(err) },
          'scheduler.tick.failed',
        )
      }
    }
    if (job.intervalMs && job.intervalMs > 0) {
      // 重复任务：按 interval 重新武装（runAt 顺延）
      const next = { ...job, runAt: Date.now() + job.intervalMs }
      this.jobs.set(job.id, next)
      this.arm(next)
    } else {
      this.jobs.delete(job.id)
    }
  }

  private arm(job: SchedulerJob): void {
    const delay = Math.max(0, job.runAt - Date.now())
    const timer = setTimeout(() => this.fire(job), delay)
    // 长定时器不阻塞进程退出
    if (typeof timer.unref === 'function') timer.unref()
    this.timers.set(job.id, timer)
  }

  onModuleDestroy(): void {
    for (const timer of this.timers.values()) {
      clearTimeout(timer)
    }
    this.timers.clear()
    this.jobs.clear()
    this.nextIds.clear()
    log.info({}, 'scheduler.destroyed')
  }
}
