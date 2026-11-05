/** Pure formatting for the 定时任务 section: absolute time, countdown, repeat. */

const MINUTE = 60_000
const HOUR = 3_600_000
const DAY = 86_400_000

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function clock(ms: number): string {
  const d = new Date(ms)
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

/**
 * `2026-11-05T18:30` — the value a `<input type="datetime-local">` expects.
 * Built from local parts on purpose: `toISOString()` would shift the clock the
 * user typed by the timezone offset.
 */
export function toDateTimeLocal(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(
    d.getHours(),
  )}:${pad2(d.getMinutes())}`
}

/** "今天 18:30" / "明天 09:30" / "11/09 09:30" / "2027/01/02 09:30". */
export function formatScheduleAt(runAt: number, now = Date.now()): string {
  const d = new Date(runAt)
  const today = new Date(now)
  today.setHours(0, 0, 0, 0)
  const target = new Date(runAt)
  target.setHours(0, 0, 0, 0)
  const days = Math.round((target.getTime() - today.getTime()) / DAY)
  if (days === 0) return `今天 ${clock(runAt)}`
  if (days === 1) return `明天 ${clock(runAt)}`
  if (days === -1) return `昨天 ${clock(runAt)}`
  if (d.getFullYear() === new Date(now).getFullYear()) {
    return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${clock(runAt)}`
  }
  return `${d.getFullYear()}/${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${clock(runAt)}`
}

/** "还有 1 天 2 小时" / "还有 12 分钟" / "即将触发"; past times read "已到点". */
export function formatCountdown(runAt: number, now = Date.now()): string {
  const delta = runAt - now
  if (delta <= 0) return '已到点'
  if (delta < MINUTE) return '即将触发'
  if (delta < HOUR) return `还有 ${Math.floor(delta / MINUTE)} 分钟`
  // Floor each unit: "还有 1 天 2 小时" is a lower bound the user can trust;
  // rounding 2h30m up to 3h would overstate the wait and never read as due.
  if (delta < DAY) {
    const hours = Math.floor(delta / HOUR)
    const minutes = Math.floor((delta % HOUR) / MINUTE)
    return minutes >= 1 ? `还有 ${hours} 小时 ${minutes} 分钟` : `还有 ${hours} 小时`
  }
  const days = Math.floor(delta / DAY)
  const hours = Math.floor((delta % DAY) / HOUR)
  return hours >= 1 ? `还有 ${days} 天 ${hours} 小时` : `还有 ${days} 天`
}

const REPEAT_LABEL: Array<{ intervalMs: number; label: string }> = [
  { intervalMs: DAY, label: '每天' },
  { intervalMs: 7 * DAY, label: '每周' },
]

/** "一次" for no interval; "每天"/"每周" for the presets; "每 N 小时" otherwise. */
export function repeatLabel(intervalMs?: number): string {
  if (!intervalMs) return '一次'
  const preset = REPEAT_LABEL.find((item) => item.intervalMs === intervalMs)
  if (preset) return preset.label
  if (intervalMs % HOUR === 0) return `每 ${intervalMs / HOUR} 小时`
  return `每 ${Math.round(intervalMs / MINUTE)} 分钟`
}

export const REPEAT_OPTIONS = [
  { id: 'once', label: '一次', intervalMs: 0 },
  { id: 'daily', label: '每天', intervalMs: DAY },
  { id: 'weekly', label: '每周', intervalMs: 7 * DAY },
] as const
