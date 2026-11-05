/**
 * Background-task presentation rules, kept out of the components so the strip,
 * the panel and the tool card's chip cannot word the same state differently.
 *
 * Nothing here decides a task's state: the host's `TaskSummary` is the truth,
 * and these are labels and numbers derived from it.
 */
import type { TuiTaskStatus, TuiTaskSummary } from '../agent/tui-types'

export const TASK_STATUS_LABEL: Record<TuiTaskStatus, string> = {
  running: '运行中',
  done: '已完成',
  failed: '失败',
  killed: '已终止',
  lost: '已丢失',
}

/** `data-tone` values the CSS colours: one per status family. */
export function taskTone(status: TuiTaskStatus): 'run' | 'ok' | 'err' | 'muted' {
  if (status === 'running') return 'run'
  if (status === 'done') return 'ok'
  if (status === 'failed') return 'err'
  return 'muted'
}

export function isSettledStatus(status: TuiTaskStatus): boolean {
  return status !== 'running'
}

/** The command on one line: a heredoc would otherwise push the row apart. */
export function commandLine(command: string, max = 80): string {
  const flat = command.replace(/\s+/g, ' ').trim()
  if (flat.length <= max) return flat
  return `${flat.slice(0, max - 1)}…`
}

/** Elapsed time: running rows use now, settled rows use the host's duration. */
export function taskElapsed(task: TuiTaskSummary, now = Date.now()): number {
  if (typeof task.durationMs === 'number') return task.durationMs
  const start = Date.parse(task.startedAt)
  const end = task.endedAt ? Date.parse(task.endedAt) : now
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 0
  return Math.max(0, end - start)
}

/** Compact span for a chip: `8s`, `3m12s`, `1h04m`. */
export function formatTaskAge(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  if (total < 60) return `${total}s`
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  if (minutes < 60) return `${minutes}m${seconds ? String(seconds).padStart(2, '0') + 's' : ''}`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return `${hours}h${String(rest).padStart(2, '0')}m`
}

/** One line of the strip / the panel's collapsed row. */
export function taskHeadline(task: TuiTaskSummary, now = Date.now()): string {
  const state = TASK_STATUS_LABEL[task.status]
  const age = formatTaskAge(taskElapsed(task, now))
  const code = task.exitCode == null ? '' : ` · ${task.exitCode}`
  return `${state}${code} · ${age}`
}

/** Exit code + truncated-log note, for the row's second line. */
export function taskDetail(task: TuiTaskSummary): string {
  const bits: string[] = []
  if (task.status === 'failed' || (task.status === 'done' && task.exitCode)) {
    bits.push(`退出码 ${task.exitCode ?? '—'}`)
  }
  if (task.timedOut) bits.push('超出前台预算')
  if (task.logTruncated) bits.push('日志已截断')
  if (task.error) bits.push(task.error)
  if (task.status === 'killed') bits.push(task.delivered ? '结果已读' : '未投递')
  return bits.join(' · ')
}

/**
 * Where the completion went. The strip uses this to explain why a finished
 * task did not wake the model (killed, silent, or the result was read first).
 */
export function wakeNote(task: TuiTaskSummary): string {
  if (!isSettledStatus(task.status)) return ''
  if (task.status === 'killed') return ''
  if (!task.notify) return '不通知模型'
  switch (task.wake) {
    case 'pending':
      return '准备唤醒'
    case 'queued':
      return '已排入对话队列'
    case 'woken':
      return '已唤醒对话'
    case 'skipped':
      return task.wakeReason ? `未唤醒：${task.wakeReason}` : '未唤醒'
    default:
      return ''
  }
}
