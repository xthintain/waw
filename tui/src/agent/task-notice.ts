// agent/task-notice.ts — how a settled background task comes back into the conversation.
//
// The wire has exactly one carrier for "new information arrived mid-run": a user
// message. So the notice must say, in its first line, that it came from the
// runtime and not from the person typing — the model reads it as an instruction
// otherwise.
import type { TuiTaskStatus as TaskStatus, TuiTaskSummary as TaskSummary } from '@waw/shared-types'

/** Prefix the desktop transcript uses to render a notice as a task card. */
export const TASK_NOTICE_TAGS: Record<TaskStatus, string> = {
  done: '【后台任务完成】',
  failed: '【后台任务失败】',
  killed: '【后台任务已终止】',
  lost: '【后台任务丢失】',
  running: '【后台任务运行中】',
}

export const TASK_NOTICE_PREFIX = '【后台任务'
/** Multiple tasks settling inside one wake window share this header. */
export const TASK_NOTICE_BATCH_PREFIX = '【后台任务】'

export function isTaskNotice(text: string): boolean {
  return text.startsWith(TASK_NOTICE_PREFIX)
}

export function formatWakeText(tasks: TaskSummary[]): string {
  const first = tasks[0]
  if (!first) return ''
  const header =
    tasks.length === 1
      ? `${TASK_NOTICE_TAGS[first.status]}${first.id} 已结束。`
      : `${TASK_NOTICE_BATCH_PREFIX}${tasks.length} 个后台任务已结束。`
  const lines = [header]
  for (const task of tasks) {
    const state = TASK_NOTICE_TAGS[task.status].replace(/[【】]/g, '')
    lines.push(
      '',
      `${task.id}（${task.kind}）${state}: exitCode=${task.exitCode ?? '—'}，耗时 ${formatDuration(
        task.durationMs,
      )}${task.error ? `，${task.error}` : ''}`,
      `命令：${task.command}`,
    )
    if (task.tailPreview?.trim()) lines.push('输出尾部：', task.tailPreview.trim())
    if (task.logTruncated) lines.push('（日志超过上限，只保留了开头部分）')
  }
  lines.push(
    '',
    `完整输出：cmd::task action=output taskId=${first.id}；其它任务：cmd::task action=list。`,
  )
  return lines.join('\n')
}

export function formatDuration(ms: number | undefined): string {
  const value = ms ?? 0
  if (value < 1000) return `${value}ms`
  const sec = Math.round(value / 1000)
  if (sec < 60) return `${sec}s`
  const min = Math.floor(sec / 60)
  return `${min}m${String(sec % 60).padStart(2, '0')}s`
}

/** One task row for tool output: compact, no log body. */
export function formatTaskLine(task: TaskSummary): string {
  return [
    task.id,
    task.status,
    `exit=${task.exitCode ?? '—'}`,
    formatDuration(task.durationMs),
    task.pid ? `pid=${task.pid}` : '',
    task.command.replace(/\s+/g, ' ').slice(0, 120),
  ]
    .filter(Boolean)
    .join('  ')
}
