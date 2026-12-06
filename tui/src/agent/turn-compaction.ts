/**
 * Explicit blocking per-turn context compaction helper for `llmTurn`.
 *
 * Extracted from `runner-support.ts` so turn compaction owns one focused file
 * and uses the SAME calibrated token scale as the feed's UI meter.
 */
import type { LlmMessage } from '@waw/llm-compat'
import type { AgentEvent } from '../feed/events.js'
import type { CompactionConnector } from '../core/connectors.js'
import type { Chain } from '../core/chain.js'
import type { CompactionDecision, CompactionInput } from './pipelines.js'
import type { LlmProvider } from './llm.js'
import type { StreamBlock } from './types.js'
import { compactToTarget, mergeCompactReports, tokenCount, type CompactReport } from './context.js'
import {
  applyModelSummary,
  compressContextExtractively,
  HARD_LIMIT_RATIO,
  modelCompressContext,
  recentStartForTokens,
  safeRecentStart,
  type ContextSummaryPort,
} from './context-summary.js'

export interface TurnCompactionInput {
  messages: LlmMessage[]
  blocks: StreamBlock[]
  signal: AbortSignal
  llm: LlmProvider
  limit: number
  threshold: number
  hardLimitThreshold?: number
  overhead: number
  calibration: number
  autoCompact?: boolean
  compactionMode?: 'summary' | 'extractive'
  compressedAtStart?: boolean
  compaction?: CompactionConnector<LlmMessage>
  contextSummary?: ContextSummaryPort
  compactionPolicy?: Chain<CompactionInput, CompactionDecision>
  compactAcc: { current: CompactReport | null }
  hardLimit: { passes: number; stalled: boolean; warned: boolean }
}

export interface TurnCompactionOutcome {
  aborted: boolean
  rawUsed: number
  used: number
  thresholdTokens: number
  enabled: boolean
  compressedThisTurn: boolean
}

export async function* runTurnCompaction(
  input: TurnCompactionInput,
): AsyncGenerator<AgentEvent, TurnCompactionOutcome> {
  const { messages, blocks, limit, threshold, overhead, calibration, compactAcc, hardLimit } = input
  const thresholdTokens = Math.max(0, Math.floor(limit * threshold))
  const hardAt = Math.floor(limit * (input.hardLimitThreshold ?? HARD_LIMIT_RATIO))
  const enabled =
    input.autoCompact !== false && (input.compaction ? input.compaction.enabled() : true)

  const measure = (): { raw: number; calibrated: number } => {
    const raw = tokenCount(messages) + overhead
    return { raw, calibrated: Math.round(raw * calibration) }
  }

  let { raw: rawUsed, calibrated: used } = measure()
  let compressedThisTurn = false

  const hardEligible =
    enabled && limit > 0 && used > hardAt && !hardLimit.stalled && hardLimit.passes < 3
  const summarySoftEligible =
    enabled &&
    input.compactionMode === 'summary' &&
    limit > 0 &&
    used > thresholdTokens &&
    !hardEligible &&
    !hardLimit.stalled &&
    hardLimit.passes < 3
  const softEligible = enabled && input.compactionMode !== 'summary'
  const policy = input.compactionPolicy
    ? input.compactionPolicy.run({
        used,
        limit,
        threshold,
        hard: hardEligible,
        soft: softEligible || summarySoftEligible,
      })
    : hardEligible
      ? 'hard'
      : softEligible || summarySoftEligible
        ? 'soft'
        : 'skip'

  const runBlockingSummary = summarySoftEligible && (policy === 'soft' || policy === 'hard')
  const runHardLimit = hardEligible && policy === 'hard'

  if (runHardLimit || runBlockingSummary) {
    const reason = runHardLimit ? 'hard-limit' : 'threshold'
    const before = used
    yield {
      type: 'context_stats',
      usedTokens: used,
      limitTokens: limit,
      thresholdTokens,
      compressed: false,
      compressing: true,
      blocking: true,
      phase: 'compacting',
      beforeTokens: before,
      enabled,
      reason,
    }

    let report: CompactReport | null = null
    let usedModelSummary = false

    if (runHardLimit) {
      const taken = input.contextSummary?.take()
      report = taken
        ? applyModelSummary(messages, taken.summary, {
            recentStart: taken.recentStart,
            contextLimitTokens: limit,
            hardLimit: true,
          })
        : null
      if (!report) {
        input.contextSummary?.invalidate()
        report = input.compaction?.extract
          ? input.compaction.extract(messages, limit, threshold, { hardLimit: true })
          : compressContextExtractively(messages, {
              thresholdTokens,
              contextLimitTokens: limit,
              hardLimit: true,
            })
      }
    } else {
      const recentTokens = Math.max(1, Math.floor(thresholdTokens * 0.2))
      const recentStart = safeRecentStart(messages, recentStartForTokens(messages, recentTokens))
      if (recentStart > 0) {
        const older = messages.slice(0, recentStart)
        try {
          const sum = await modelCompressContext(input.llm, older, { signal: input.signal })
          if (input.signal.aborted) {
            yield {
              type: 'context_stats',
              usedTokens: used,
              limitTokens: limit,
              thresholdTokens,
              compressed: Boolean(input.compressedAtStart),
              compressing: false,
              blocking: false,
              phase: 'idle',
              enabled,
              reason,
            }
            return { aborted: true, rawUsed, used, thresholdTokens, enabled, compressedThisTurn }
          }
          if (sum.compressed) {
            report = applyModelSummary(messages, sum.summary, {
              recentStart,
              contextLimitTokens: limit,
            })
            usedModelSummary = Boolean(report)
          }
        } catch {
          if (input.signal.aborted) {
            yield {
              type: 'context_stats',
              usedTokens: used,
              limitTokens: limit,
              thresholdTokens,
              compressed: Boolean(input.compressedAtStart),
              compressing: false,
              blocking: false,
              phase: 'idle',
              enabled,
              reason,
            }
            return { aborted: true, rawUsed, used, thresholdTokens, enabled, compressedThisTurn }
          }
        }
      }
      if (!report) {
        report = input.compaction?.extract
          ? input.compaction.extract(messages, limit, 0)
          : compressContextExtractively(messages, {
              thresholdTokens: 0,
              contextLimitTokens: limit,
            })
      }
    }

    if (report) {
      compactAcc.current = mergeCompactReports(compactAcc.current, report)
      hardLimit.passes += 1
      compressedThisTurn = true
      const after = measure()
      rawUsed = after.raw
      used = after.calibrated
      const reduction = before > 0 ? (before - used) / before : 0
      if (reduction < 0.05) hardLimit.stalled = true
      yield {
        type: 'context_stats',
        usedTokens: used,
        limitTokens: limit,
        thresholdTokens,
        compressed: true,
        compressing: false,
        blocking: false,
        phase: 'done',
        beforeTokens: before,
        savedTokens: Math.max(0, before - used),
        enabled,
        reason: runHardLimit ? 'hard-limit' : usedModelSummary ? 'summary-ready' : 'fallback',
      }
    } else {
      yield {
        type: 'context_stats',
        usedTokens: used,
        limitTokens: limit,
        thresholdTokens,
        compressed: Boolean(input.compressedAtStart),
        compressing: false,
        blocking: false,
        phase: 'idle',
        enabled,
        reason,
      }
      if (runHardLimit && !hardLimit.warned) {
        hardLimit.warned = true
        hardLimit.stalled = true
        const warning: StreamBlock = {
          kind: 'meta',
          metaKind: 'compaction',
          text: '上下文已达 90% 硬上限，但没有可压缩的内容；本轮继续。',
        }
        blocks.push(warning)
        yield { type: 'block', block: warning }
      }
    }
  }

  if (softEligible && !compressedThisTurn && (policy === 'soft' || policy === 'hard')) {
    const before = used
    const report = input.compaction
      ? input.compaction.compact(messages, limit, threshold)
      : compactToTarget(messages, limit, threshold)
    if (report) {
      compactAcc.current = mergeCompactReports(compactAcc.current, report)
      compressedThisTurn = true
      const after = measure()
      rawUsed = after.raw
      used = after.calibrated
      yield {
        type: 'context_stats',
        usedTokens: used,
        limitTokens: limit,
        thresholdTokens,
        compressed: true,
        compressing: false,
        blocking: false,
        phase: 'done',
        beforeTokens: before,
        savedTokens: Math.max(0, before - used),
        enabled,
        reason: 'threshold',
      }
    }
  }

  yield { type: 'metrics', metrics: { ctxUsed: used } }
  if (!compressedThisTurn) {
    yield {
      type: 'context_stats',
      usedTokens: used,
      limitTokens: limit,
      thresholdTokens,
      compressed: Boolean(input.compressedAtStart),
      compressing: false,
      blocking: false,
      phase: 'idle',
      enabled,
      reason: 'run',
    }
  }

  return { aborted: false, rawUsed, used, thresholdTokens, enabled, compressedThisTurn }
}
