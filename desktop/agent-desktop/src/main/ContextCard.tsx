import { useEffect, useRef, useState } from 'react'
import { useLlmHub } from '../llm/store'
import { averageTokPerSec, sessionOwnsRun, sessionUsage, useDesktop } from '../store'
import type { ChatMessage, ContextStats, UsageMeter } from '../types'

/** How often the corner line is recomputed while a run is streaming. */
const SAMPLE_MS = 5000

/** Same chars/4 estimate the TUI uses for context. */
function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4)
}

function charsToTokens(chars: number): number {
  return Math.ceil(chars / 4)
}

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
}

function snapshot(
  usage: UsageMeter,
  messages: ChatMessage[],
  stats: ContextStats | undefined,
  capFallback: number,
  storedRate: number | null,
  running: boolean,
): MeterSnap {
  const cap = stats?.limitTokens || usage.ctxCap || capFallback
  const generated = running ? charsToTokens(usage.outChars) : 0
  const used = stats
    ? Math.min(cap > 0 ? cap : Number.MAX_SAFE_INTEGER, stats.usedTokens + generated)
    : usage.ctxUsed > 0
      ? usage.ctxUsed + generated
      : estimateMessages(messages)
  const threshold = stats?.thresholdTokens ?? (cap > 0 ? Math.floor(cap * 0.85) : 0)
  const compressed = stats?.compressed ?? usage.compressed ?? false
  const compressing = stats?.compressing ?? usage.compressing ?? false
  const over = cap > 0 && used > cap
  const high = threshold > 0 && used >= threshold
  const live = averageTokPerSec(usage)
  const rate = running ? live : (live ?? storedRate)
  return {
    usedLabel: formatTok(used),
    capLabel: cap > 0 ? formatTok(cap) : '—',
    thresholdLabel: threshold > 0 ? formatTok(threshold) : '—',
    status: compressing
      ? '压缩中…'
      : compressed
        ? '已压缩'
        : over
          ? '超窗口'
          : high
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
    snapshot(usage, messages, stats, capFallback, storedRate, running),
  )

  useEffect(() => {
    if (running) return
    const next = inputs.current
    setShown(
      snapshot(next.usage, next.messages, next.stats, next.capFallback, next.storedRate, false),
    )
  }, [running, session.id, usage, messages, stats, capFallback, storedRate])

  useEffect(() => {
    if (!running) return
    const publish = () => {
      const next = inputs.current
      setShown(
        snapshot(next.usage, next.messages, next.stats, next.capFallback, next.storedRate, true),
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
      aria-label={`当前上下文 ${shown.usedLabel}，上限 ${shown.capLabel}，压缩阈值 ${shown.thresholdLabel}${
        shown.status ? `，${shown.status}` : ''
      }，平均 ${shown.rateLabel}`}
    >
      <span className="ctx-line-used">{shown.usedLabel}</span>
      <span className="ctx-line-cap"> / {shown.capLabel}</span>
      {shown.status ? <span className="ctx-line-status"> · {shown.status}</span> : null}
      <span className="ctx-line-rate">{shown.rateLabel}</span>
    </p>
  )
}
