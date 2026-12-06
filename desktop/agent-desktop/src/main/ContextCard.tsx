import { useEffect, useRef, useState } from 'react'
import { useLlmHub } from '../llm/store'
import { getStreamStats } from '../agent/stream-store'
import { liveTokPerSec, sessionOwnsRun, sessionUsage, useDesktop } from '../store'
import { estimateTokens } from '../lib/token-estimate'
import type { ChatMessage, ContextStats, UsageMeter } from '../types'

/** How often the corner line is recomputed while a run is streaming. */
const SAMPLE_MS = 1000

/** No deltas in flight: the reading is the committed usage alone. */
const ZERO_BUFFER = { tokens: 0, activeMs: 0 }

/** Same CJK-aware estimate the TUI uses for a whole conversation. */
function estimateMessages(messages: ChatMessage[]): number {
  let total = 0
  for (const message of messages) {
    total += estimateTokens(message.text)
    for (const part of message.thinking ?? []) total += estimateTokens(part.text)
    for (const tool of message.tools) {
      total += estimateTokens(tool.args)
      total += estimateTokens(tool.result)
    }
  }
  return total
}

function formatTok(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '0'
  if (n >= 1_000_000) {
    const v = n / 1_000_000
    return `${v >= 10 ? Math.round(v) : trim1(v)}M`
  }
  if (n >= 10_000) return `${Math.round(n / 1000)}k`
  if (n >= 1000) return `${trim1(n / 1000)}k`
  return String(Math.round(n))
}

function trim1(v: number): string {
  return v.toFixed(1).replace(/\.0$/, '')
}

function formatRate(rate: number | null | undefined): string {
  if (rate == null || !Number.isFinite(rate) || rate <= 0) return '— tok/s'
  return `${rate >= 100 ? Math.round(rate) : trim1(rate)} tok/s`
}

type MeterSnap = {
  usedLabel: string
  capLabel: string
  thresholdLabel: string
  status: string
  rateLabel: string
  high: boolean
  /** What the request carries, for the tooltip: prompt / tools / history. */
  breakdown: string
}

function snapshot(
  usage: UsageMeter,
  messages: ChatMessage[],
  stats: ContextStats | undefined,
  capFallback: number,
  storedRate: number | null,
  running: boolean,
  /** Deltas still in the stream buffer, which the reducer has not seen yet. */
  buffered: { tokens: number; activeMs: number },
): MeterSnap {
  const cap = stats?.limitTokens || usage.ctxCap || capFallback
  const compressing = stats?.compressing ?? usage.compressing ?? false
  // `stats.usedTokens` is the single calibrated server truth for the full
  // conversation on the wire. Only add the currently streaming uncommitted burst
  // (`buffered.tokens`, which resets to 0 on every turn commit) — NEVER add
  // cumulative `usage.outTokens` from earlier tool rounds, which are already
  // counted in `stats.historyTokens` and caused +/-35k jumps every turn.
  const liveDelta = running && !compressing ? buffered.tokens : 0
  const used = stats
    ? stats.usedTokens + liveDelta
    : usage.ctxUsed > 0
      ? usage.ctxUsed + liveDelta
      : estimateMessages(messages)
  const threshold = stats?.thresholdTokens ?? (cap > 0 ? Math.floor(cap * 0.85) : 0)
  const over = cap > 0 && used > cap
  const atThreshold = threshold > 0 && used >= threshold
  const nearThreshold = threshold > 0 && !atThreshold && used >= threshold * 0.9
  const high = atThreshold || nearThreshold
  const live = liveTokPerSec(usage, buffered.tokens, buffered.activeMs)
  const rate = running ? live : (storedRate ?? live)
  const parts =
    stats?.promptTokens != null || stats?.toolTokens != null || stats?.historyTokens != null
      ? `提示词 ${formatTok(stats.promptTokens ?? 0)} · 工具 ${formatTok(
          stats.toolTokens ?? 0,
        )} · 对话 ${formatTok(stats.historyTokens ?? 0)}`
      : ''
  const source = stats ? (stats.measured ? '实测' : '估算') : ''
  return {
    usedLabel: formatTok(used),
    capLabel: cap > 0 ? formatTok(cap) : '—',
    thresholdLabel: threshold > 0 ? formatTok(threshold) : '—',
    breakdown: [parts, source].filter(Boolean).join(' · '),
    status: compressing
      ? '压缩中…'
      : over
        ? '超窗口'
        : atThreshold
          ? stats?.enabled === false
            ? '高占用'
            : '待压缩'
          : nearThreshold
            ? '接近阈值'
            : '',
    rateLabel: formatRate(rate),
    high,
  }
}

export function ContextCard() {
  const { state, session } = useDesktop()
  const hub = useLlmHub()
  // The window belongs to the model THIS conversation is bound to; the hub
  // pointer may already have moved to another session's model.
  const boundModel = hub.models.find((model) => model.id === session.modelId)
  const activeModel = hub.models.find((model) => model.id === hub.activeModelId)
  const stats = state.contextBySession[session.id]
  const capFallback = (boundModel ?? activeModel)?.contextTokens ?? 0
  const running = sessionOwnsRun(state, session.id)
  const usage = sessionUsage(state, session.id)
  const messages = session.messages
  const storedRate = session.avgTokPerSec
  const inputs = useRef({ usage, messages, stats, capFallback, storedRate, running })
  inputs.current = { usage, messages, stats, capFallback, storedRate, running }
  const [shown, setShown] = useState(() =>
    snapshot(usage, messages, stats, capFallback, storedRate, running, ZERO_BUFFER),
  )

  useEffect(() => {
    if (running) return
    const next = inputs.current
    setShown(
      snapshot(
        next.usage,
        next.messages,
        next.stats,
        next.capFallback,
        next.storedRate,
        false,
        ZERO_BUFFER,
      ),
    )
  }, [running, session.id, usage, messages, stats, capFallback, storedRate])

  useEffect(() => {
    if (!running) return
    // Streaming deltas never reach the reducer; the meter has to ask the buffer
    // for them or a long reply shows no rate until it is committed.
    const publish = () => {
      const next = inputs.current
      setShown(
        snapshot(
          next.usage,
          next.messages,
          next.stats,
          next.capFallback,
          next.storedRate,
          true,
          getStreamStats(session.id),
        ),
      )
    }
    publish()
    const id = window.setInterval(publish, SAMPLE_MS)
    return () => {
      window.clearInterval(id)
      publish()
    }
  }, [running, session.id])

  return (
    <p
      className="ctx-line"
      data-level={shown.high ? 'high' : undefined}
      title={
        shown.breakdown
          ? `上下文 ${shown.usedLabel}：${shown.breakdown}`
          : `上下文 ${shown.usedLabel} / ${shown.capLabel}`
      }
      aria-label={`当前上下文 ${shown.usedLabel}，上限 ${shown.capLabel}，压缩阈值 ${shown.thresholdLabel}${
        shown.breakdown ? `（${shown.breakdown}）` : ''
      }${shown.status ? `，${shown.status}` : ''}，平均 ${shown.rateLabel}`}
    >
      <span className="ctx-line-used">{shown.usedLabel}</span>
      <span className="ctx-line-cap"> / {shown.capLabel}</span>
      {shown.status ? <span className="ctx-line-status"> · {shown.status}</span> : null}
      <span className="ctx-line-rate">{shown.rateLabel}</span>
    </p>
  )
}
