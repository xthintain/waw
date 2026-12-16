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
import type { CompactionArchiveSaver, StreamBlock } from './types.js'
import { formatArchivePromptNotice } from './compaction-archive.js'
import { createNotice, noticeMetaBlock } from './notice.js'
import {
  compactNote,
  compactToTarget,
  mergeCompactReports,
  toCompactionSummary,
  tokenCount,
  type CompactReport,
} from './context.js'
import {
  applyModelSummary,
  compressContextExtractively,
  computeRecentBudgetTokens,
  HARD_LIMIT_RATIO,
  modelCompressContext,
  recentStartForTokens,
  safeRecentStart,
  stampArchiveNotice,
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
  saveArchive?: CompactionArchiveSaver
  compactAcc: { current: CompactReport | null }
  hardLimit: { passes: number; stalled: boolean; warned: boolean; stalledAtMessages?: number }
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

  // A previous stall only blocks immediate retry on the SAME messages; once new
  // turns accumulate in a long run, re-enable compaction automatically.
  if (
    hardLimit.stalled &&
    hardLimit.stalledAtMessages !== undefined &&
    messages.length >= hardLimit.stalledAtMessages + 4
  ) {
    hardLimit.stalled = false
    hardLimit.passes = 0
    hardLimit.stalledAtMessages = undefined
  }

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
    let folded: { older: LlmMessage[]; summaryBody: string } | null = null
    const captureFolded = (older: unknown[], summaryBody: string): void => {
      folded = { older: older as LlmMessage[], summaryBody }
    }
    const historyRawBefore = tokenCount(messages)

    if (runHardLimit) {
      const taken = input.contextSummary?.take()
      report = taken
        ? applyModelSummary(messages, taken.summary, {
            recentStart: taken.recentStart,
            contextLimitTokens: limit,
            hardLimit: true,
            onFolded: captureFolded,
          })
        : null
      if (!report) {
        input.contextSummary?.invalidate()
        report = input.compaction?.extract
          ? input.compaction.extract(messages, limit, threshold, {
              hardLimit: true,
              onFolded: captureFolded,
            })
          : compressContextExtractively(messages, {
              thresholdTokens,
              contextLimitTokens: limit,
              hardLimit: true,
              onFolded: captureFolded,
            })
      }
    } else {
      const recentTokens = computeRecentBudgetTokens(historyRawBefore)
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
              onFolded: captureFolded,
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
          ? input.compaction.extract(messages, limit, 0, { onFolded: captureFolded })
          : compressContextExtractively(messages, {
              thresholdTokens: 0,
              contextLimitTokens: limit,
              onFolded: captureFolded,
            })
      }
    }

    if (report) {
      compressedThisTurn = true
      const historyCalBefore = Math.round(historyRawBefore * calibration)
      let historyCalAfter = Math.round(tokenCount(messages) * calibration)
      let after = measure()
      let archiveId: string | undefined
      const foldedSnap = folded as { older: LlmMessage[]; summaryBody: string } | null
      if (input.saveArchive && foldedSnap && foldedSnap.older.length > 0) {
        const preReductionPct =
          historyCalBefore > 0
            ? Math.max(
                0,
                Math.min(
                  100,
                  Math.round(((historyCalBefore - historyCalAfter) / historyCalBefore) * 100),
                ),
              )
            : 0
        try {
          const saved = await input.saveArchive({
            mode: report.mode ?? 'extractive',
            messages: foldedSnap.older,
            summary: foldedSnap.summaryBody,
            keptCount: report.keptRecent ?? Math.max(0, messages.length - 1),
            historyBeforeTokens: historyCalBefore,
            historyAfterTokens: historyCalAfter,
            historyReductionPct: preReductionPct,
            beforeTokens: before,
            afterTokens: after.calibrated,
          })
          if (saved) {
            archiveId = saved
            stampArchiveNotice(messages, formatArchivePromptNotice(saved, foldedSnap.older.length))
            after = measure()
            historyCalAfter = Math.round(tokenCount(messages) * calibration)
          }
        } catch {
          /* archive persistence is best-effort; never fail a completed compaction */
        }
      }
      rawUsed = after.raw
      used = after.calibrated
      const historyReductionPct =
        historyCalBefore > 0
          ? Math.max(
              0,
              Math.min(
                100,
                Math.round(((historyCalBefore - historyCalAfter) / historyCalBefore) * 100),
              ),
            )
          : 0
      const enrichedReport: CompactReport = {
        ...report,
        before,
        after: used,
        historyBefore: historyCalBefore,
        historyAfter: historyCalAfter,
        historyReductionPct,
        ...(archiveId ? { archiveId } : {}),
      }
      const reduction = before > 0 ? (before - used) / before : 0
      if (reduction < 0.05) {
        hardLimit.passes += 1
        hardLimit.stalled = true
        hardLimit.stalledAtMessages = messages.length
      } else {
        // Meaningful reduction succeeded: reset consecutive stall counter so a
        // 200+ step run can compact as many times as needed across its lifetime.
        hardLimit.passes = 0
        hardLimit.stalled = false
        hardLimit.stalledAtMessages = undefined
      }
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
      // Emit the compaction notice into the transcript IMMEDIATELY instead of
      // deferring until `calls.length === 0`, which hides it for the entire
      // duration of a 200+ step tool run.
      const noteBlock: StreamBlock = {
        kind: 'meta',
        metaKind: 'compaction',
        text: compactNote(enrichedReport, limit, threshold),
        compaction: toCompactionSummary(enrichedReport, {
          limitTokens: limit,
          thresholdTokens,
        }),
      }
      blocks.push(noteBlock)
      yield { type: 'block', block: noteBlock }
    } else {
      hardLimit.passes += 1
      hardLimit.stalled = true
      hardLimit.stalledAtMessages = messages.length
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
        const at = Date.now()
        const warning: StreamBlock = noticeMetaBlock(
          createNotice({
            kind: 'context-warning',
            severity: 'warn',
            title: '上下文接近硬上限',
            at,
          }),
          '上下文已达 90% 硬上限，但没有可压缩的内容；本轮继续。',
        )
        if (warning.kind === 'meta') {
          warning.compaction = {
            beforeTokens: before,
            afterTokens: used,
            limitTokens: limit,
            thresholdTokens,
            droppedCount: 0,
            mode: 'warning',
            hardLimit: true,
            at,
          }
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
