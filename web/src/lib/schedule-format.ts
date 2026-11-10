// `/loop` 定时任务的展示格式化：纯函数，便于单测。
// 时间来自 `SessionSchedule.runAt`（ISO 字符串）；「现在」可注入，测试不依赖系统时钟。

export interface ScheduleTiming {
  /** 相对时间：`3 分钟后` / `12 秒前` / `即将触发` */
  relative: string
  /** 绝对时间：`今天 14:05` / `明天 09:30` / `2026-11-12 08:00` */
  absolute: string
  /** 已过点（tick 尚未执行或时钟有偏差） */
  overdue: boolean
}

export function describeRunAt(runAtIso: string, now = Date.now()): ScheduleTiming {
  const ts = Date.parse(runAtIso)
  if (Number.isNaN(ts)) {
    return { relative: '时间未知', absolute: runAtIso, overdue: false }
  }
  const diff = ts - now
  return {
    relative: formatRelative(diff),
    absolute: formatAbsolute(ts, now),
    overdue: diff < 0,
  }
}

export function formatRelative(diffMs: number): string {
  const abs = Math.abs(diffMs)
  if (abs < 5_000) return '即将触发'
  const suffix = diffMs < 0 ? '前' : '后'
  if (abs < 60_000) return `${Math.round(abs / 1000)} 秒${suffix}`
  // 先取整到分钟再拆分：避免 59.6 分钟显示成「60 分钟」、119.6 分钟显示成「1 小时 60 分钟」。
  const totalMinutes = Math.round(abs / 60_000)
  if (totalMinutes < 60) return `${totalMinutes} 分钟${suffix}`
  if (abs < 86_400_000) {
    const hours = Math.floor(totalMinutes / 60)
    const minutes = totalMinutes % 60
    return minutes > 0 ? `${hours} 小时 ${minutes} 分钟${suffix}` : `${hours} 小时${suffix}`
  }
  return `${Math.round(abs / 86_400_000)} 天${suffix}`
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

export function formatAbsolute(ts: number, now = Date.now()): string {
  const d = new Date(ts)
  const clock = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  const today = new Date(now)
  if (d.toDateString() === today.toDateString()) return `今天 ${clock}`
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1)
  if (d.toDateString() === tomorrow.toDateString()) return `明天 ${clock}`
  const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  return `${date} ${clock}`
}

/** 重复间隔文案；一次性任务返回 null。 */
export function formatInterval(intervalMs?: number): string | null {
  if (!intervalMs || intervalMs <= 0) return null
  if (intervalMs % 86_400_000 === 0) return `每 ${intervalMs / 86_400_000} 天`
  if (intervalMs % 3_600_000 === 0) return `每 ${intervalMs / 3_600_000} 小时`
  if (intervalMs % 60_000 === 0) return `每 ${intervalMs / 60_000} 分钟`
  if (intervalMs % 1_000 === 0) return `每 ${intervalMs / 1_000} 秒`
  return `每 ${intervalMs} 毫秒`
}
