// 状态栏「本轮」墙钟 + 上下文窗口取值：与流事件分发解耦，供 ChatPage / dispatch 共用。
import type { ChatRunStatus } from './chat-run-status'

/** 仅在服务端/Hub 都没给出窗口时使用；不得压过 run_started / sessionMeta 的权威值。 */
const FALLBACK_CONTEXT_LIMIT = 128000

export function firstPositive(...vals: Array<number | undefined | null>): number | undefined {
  for (const v of vals) {
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v
  }
  return undefined
}

export function resolveContextLimit(...vals: Array<number | undefined | null>): number {
  return firstPositive(...vals) ?? FALLBACK_CONTEXT_LIMIT
}

export function parseStartedAtMs(startedAt: string | undefined): number | null {
  if (!startedAt) return null
  const t = Date.parse(startedAt)
  return Number.isFinite(t) ? t : null
}

export function elapsedMsFromStartedAt(startedAt: string | undefined, now = Date.now()): number {
  const startedMs = parseStartedAtMs(startedAt)
  if (startedMs == null) return 0
  return Math.max(0, now - startedMs)
}

/**
 * 状态栏「本轮」时长的显示格式，按量级换单位：
 * 一分钟内以整数秒展示（`0s`、`28s`，不带小数），一小时内 `分:秒`（`1:32`），
 * 再长只到小时+分钟（`1h5min`）。
 *
 * 秒级向下取整，避免 59.9s 提前进位到 60s。负数按 0 处理。
 */
export function formatRunDuration(ms: number): string {
  const totalSec = Math.floor(Math.max(0, ms) / 1000)
  if (totalSec < 60) return `${totalSec}s`
  if (totalSec < 3600) {
    const m = Math.floor(totalSec / 60)
    const s = totalSec % 60
    return `${m}:${String(s).padStart(2, '0')}`
  }
  const h = Math.floor(totalSec / 3600)
  const m = Math.floor((totalSec % 3600) / 60)
  return `${h}h${m}min`
}

/** 把本轮墙钟起点写入 ref；无 startedAt 则清空，避免切会话后接着上一个会话的表。 */
export function bindRunClock(
  runStartedAt: { current: number | null },
  startedAt: string | undefined,
): number | null {
  const startedMs = parseStartedAtMs(startedAt)
  runStartedAt.current = startedMs
  return startedMs
}

/** 把 GET /sessions/:id/context 合并进状态栏：刷新后也能续表，且不冲掉已在跑的 memory_sync。 */
export function mergeContextGetIntoStatus(
  prev: ChatRunStatus | null,
  c: {
    usedTokens: number
    limitTokens: number
    thresholdTokens: number
    compressed: boolean
    running?: boolean
    startedAt?: string
  },
  runStartedAt: { current: number | null },
): ChatRunStatus {
  const tokens = {
    usedTokens: c.usedTokens,
    limitTokens: c.limitTokens,
    thresholdTokens: c.thresholdTokens,
    compressed: c.compressed,
  }
  if (prev?.running) {
    if (!runStartedAt.current && c.startedAt) bindRunClock(runStartedAt, c.startedAt)
    return { ...prev, ...tokens }
  }
  if (c.running && c.startedAt) {
    bindRunClock(runStartedAt, c.startedAt)
    return {
      ...prev,
      ...tokens,
      elapsedMs: elapsedMsFromStartedAt(c.startedAt),
      running: true,
    }
  }
  return {
    gitBranch: prev?.gitBranch,
    gitRemote: prev?.gitRemote,
    remoteLabel: prev?.remoteLabel,
    remoteStatus: prev?.remoteStatus,
    workspaceName: prev?.workspaceName,
    primaryRoot: prev?.primaryRoot,
    writableRoots: prev?.writableRoots,
    ...tokens,
    elapsedMs: 0,
    running: false,
  }
}
