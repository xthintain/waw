/**
 * Recognise the runtime's background-task notice inside a user-role message.
 *
 * A settled task comes back to the conversation as a user message — the wire
 * has no other carrier for "new information arrived mid-run". It is not the
 * person typing, so the transcript must not draw it as one: the host's own
 * text is the contract here (`tui/src/agent/task-notice.ts`), and this parser
 * only reads what that formatter writes (prefix, ids, per-task lines).
 *
 * Parsing is deliberately loose: an unknown shape still renders as a plain
 * user bubble, because losing the user's own words is worse than showing a
 * notice unstyled.
 */
import type { TuiTaskStatus } from '../agent/tui-types'

export type TaskNotice = {
  /** `后台任务完成` etc., without the corner brackets. */
  title: string
  /** Every status the notice names; a batch can carry several. */
  statuses: TuiTaskStatus[]
  taskIds: string[]
  /** Body lines after the header, trimmed and without blanks. */
  details: string[]
  raw: string
  tone: 'ok' | 'err' | 'run' | 'muted'
}

const PREFIX = '【后台任务'

const SINGLE_TAGS: Array<[string, TuiTaskStatus]> = [
  ['后台任务完成', 'done'],
  ['后台任务失败', 'failed'],
  ['后台任务已终止', 'killed'],
  ['后台任务丢失', 'lost'],
  ['后台任务运行中', 'running'],
]

const BODY_STATUS: Array<[RegExp, TuiTaskStatus]> = [
  [/已完成|完成:/, 'done'],
  [/失败:/, 'failed'],
  [/已终止|终止:/, 'killed'],
  [/丢失:/, 'lost'],
]

function toneOf(statuses: TuiTaskStatus[]): TaskNotice['tone'] {
  if (statuses.includes('running')) return 'run'
  if (statuses.includes('failed') || statuses.includes('lost')) return 'err'
  if (statuses.length > 0 && statuses.every((s) => s === 'killed')) return 'muted'
  if (statuses.includes('done')) return 'ok'
  return 'muted'
}

/** Task ids appear as `task-… 已结束。` on the header and `task-…（shell）` in the body. */
function collectIds(lines: string[]): string[] {
  const ids = new Set<string>()
  for (const line of lines) {
    for (const match of line.matchAll(/taskId=([A-Za-z0-9_.:-]+)/g)) ids.add(match[1]!)
  }
  for (const line of lines) {
    const head = /^([A-Za-z0-9_.:-]+)\s*(?:（|\(|已结束)/.exec(line)
    if (head && !/^【/.test(line)) ids.add(head[1]!)
  }
  return [...ids]
}

export function parseTaskNotice(text: string): TaskNotice | null {
  const trimmed = text.trimStart()
  if (!trimmed.startsWith(PREFIX)) return null
  const lines = trimmed.split('\n')
  const header = lines[0] ?? ''
  const close = header.indexOf('】')
  if (close < 0) return null
  const tag = header.slice(1, close)
  const headerRest = header.slice(close + 1).trim()

  const statuses: TuiTaskStatus[] = []
  const single = SINGLE_TAGS.find(([name]) => name === tag)
  if (single) statuses.push(single[1])

  const body = lines.slice(1)
  for (const line of body) {
    for (const [pattern, status] of BODY_STATUS) {
      if (pattern.test(line) && !statuses.includes(status)) statuses.push(status)
    }
  }
  // A batch header names no status; its body lines do. Neither → unknown.
  const title = single ? tag : tag === '后台任务' ? '后台任务' : tag

  return {
    title,
    statuses,
    taskIds: collectIds([headerRest, ...body]),
    details: body.map((line) => line.trim()).filter(Boolean),
    raw: trimmed,
    tone: toneOf(statuses),
  }
}
