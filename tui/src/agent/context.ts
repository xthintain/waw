// agent/context.ts — token estimate + over-window compression (no PG/Redis).
import type { LlmMessage } from '@waw/llm-compat'
import { llmUserText } from '@waw/llm-compat'
import { fmtCount } from '../lib/format.js'

/**
 * CJK ideographs, kana and hangul.
 *
 * These do NOT cost a quarter token each the way Latin text does: a modern
 * tokenizer spends roughly one token per character. Dividing them by four — the
 * old blanket rule — made a Chinese prompt look three times smaller than the
 * request really was, so a 400k-token conversation showed as 130k.
 */
const CJK_RANGES = new RegExp(
  '[\\u3000-\\u303f\\u3040-\\u30ff\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff\\uac00-\\ud7af\\uff00-\\uffef]',
  'g',
)

/**
 * How small a provider-reported prompt count may be, relative to this turn's
 * local estimate, before it stops describing the request.
 *
 * Some gateways report only the uncached delta after server-side prompt
 * caching and zero the cache fields: a 224k-token request comes back as
 * `usage.input_tokens: 2409`. Treating that as the window's fill level made the
 * context meter collapse to a few thousand and rebound to the estimate every
 * LLM round — the "200k ↔ 1.4k" flicker. A tokenizer can differ by a fraction,
 * never by two orders of magnitude, so below this ratio the estimate wins.
 */
export const MEASURED_PROMPT_MIN_RATIO = 0.5

export function estimateTokens(text: string): number {
  if (!text) return 0
  const cjk = text.match(CJK_RANGES)?.length ?? 0
  // ASCII costs ~4 chars/token; CJK ~1 char/token. Provider-reported usage
  // replaces this whenever the endpoint sends it (see `context_stats.measured`).
  return Math.ceil(cjk + (text.length - cjk) / 4)
}

/** Per-image character cap, mirroring the agent-service estimator. */
const IMAGE_CHAR_CAP = 24_000

/**
 * Estimate the tokens a message list will cost.
 *
 * Counts user text, image URLs (capped per image), assistant text and the full
 * `tool_calls` JSON, and tool-result bodies. `tokenCount` is the historical
 * entry point; both names point at this one estimator so a compaction decision
 * and the `ctxUsed` metric can never disagree.
 */
export function estimateMessageTokens(messages: LlmMessage[]): number {
  let tokens = 0
  for (const m of messages) {
    if (m.role === 'user') {
      tokens += estimateTokens(llmUserText(m.content))
      if (Array.isArray(m.content)) {
        for (const p of m.content) {
          if (p.type === 'image_url') {
            // Image URLs are base64/ASCII: keep the character cap and the /4 rule.
            tokens += Math.ceil(Math.min(p.image_url.url.length, IMAGE_CHAR_CAP) / 4)
          }
        }
      }
    } else if (m.role === 'tool') {
      tokens += estimateTokens(m.content)
    } else {
      tokens += estimateTokens(m.content ?? '')
      if (m.tool_calls?.length) tokens += estimateTokens(JSON.stringify(m.tool_calls))
    }
  }
  return tokens
}

export function tokenCount(messages: LlmMessage[]): number {
  return estimateMessageTokens(messages)
}

/** What a compacted body is replaced with. Exported so callers can tell them apart. */
export const COMPACTED = '[compacted]'

/**
 * Hysteresis: fire when usage crosses the high watermark, keep dropping until
 * the low watermark. Using the SAME fraction for both (the old 0.85/0.85 bug)
 * produced theatre like "85k → 84k" — one tiny tool body got us under the
 * line and the pass stopped, freeing nothing useful and firing again next turn.
 */
export const COMPACT_TRIGGER = 0.85
export const COMPACT_TARGET = 0.6

/** True when usage has crossed the high watermark and an automatic pass should run. */
export function shouldCompact(used: number, cap: number, trigger = COMPACT_TRIGGER): boolean {
  if (cap <= 0) return false
  return used > cap * trigger
}

/** True while usage is still above the low watermark the pass aims for. */
export function aboveCompactTarget(used: number, cap: number, target = COMPACT_TARGET): boolean {
  if (cap <= 0) return false
  return used > cap * target
}

/** What one compaction pass did, or null when there was nothing to drop. */
export interface CompactReport {
  /** Tool results whose body was replaced in this pass. */
  dropped: number
  before: number
  after: number
  /** How the context was reduced. Absent means the legacy tool-body trim. */
  mode?: 'tool-trim' | 'extractive' | 'model-summary'
  /** True when the pass was forced by the 90%-of-window hard limit. */
  hardLimit?: boolean
  /** Number of recent messages kept verbatim. */
  keptRecent?: number
  /** Number of older messages folded into the summary. */
  olderCount?: number
}

/**
 * Low watermark for a given high watermark. Keeps the same ratio as the
 * defaults (0.85 → 0.60) so a custom trigger still leaves real headroom.
 */
export function resolveCompactTarget(trigger: number, target?: number): number {
  if (target != null) return target
  if (trigger <= 0) return COMPACT_TARGET
  return Math.min(COMPACT_TARGET, (trigger * COMPACT_TARGET) / COMPACT_TRIGGER)
}

/**
 * Compact until the context is at or under the TARGET, or until nothing is left.
 *
 * ONE entry point for both callers — the runner's automatic pass before a turn and
 * the user's `/compact` — because two copies of "how much to drop" would drift.
 *
 * `trigger` decides WHETHER to start (automatic pass). `target` decides HOW FAR
 * to go. Pass `trigger = 0` from `/compact` so a manual request always runs down
 * to the target even when currently under the high watermark.
 */
export function compactToTarget(
  messages: LlmMessage[],
  cap: number,
  trigger = COMPACT_TRIGGER,
  target?: number,
): CompactReport | null {
  const before = tokenCount(messages)
  if (!shouldCompact(before, cap, trigger)) return null

  const floor = Math.floor(cap * resolveCompactTarget(trigger, target))
  const compactedCost = estimateTokens(COMPACTED)
  let now = before
  let dropped = 0
  // Oldest → newest: recent tool output is what the model still needs.
  for (let i = 0; i < messages.length; i++) {
    if (now <= floor) break
    const m = messages[i]
    if (!m || m.role !== 'tool' || m.content === COMPACTED) continue
    const body = typeof m.content === 'string' ? m.content : ''
    const freed = Math.max(0, estimateTokens(body) - compactedCost)
    messages[i] = { ...m, content: COMPACTED }
    now -= freed
    dropped++
  }

  if (dropped === 0 || now >= before) return null
  return { dropped, before, after: Math.max(0, now), mode: 'tool-trim' }
}

/** Fold several per-turn reports into one run-level notice. */
export function mergeCompactReports(
  into: CompactReport | null,
  next: CompactReport,
): CompactReport {
  if (!into) return { ...next }
  return {
    dropped: into.dropped + next.dropped,
    before: into.before,
    after: next.after,
    mode:
      next.mode === 'model-summary' || into.mode === 'model-summary'
        ? 'model-summary'
        : (next.mode ?? into.mode),
    hardLimit: Boolean(into.hardLimit || next.hardLimit),
    keptRecent: next.keptRecent ?? into.keptRecent,
    olderCount: (into.olderCount ?? 0) + (next.olderCount ?? 0),
  }
}

/** The one wording for "the context was compacted", wherever it is reported. */
export function compactNote(
  r: CompactReport,
  cap: number,
  trigger = COMPACT_TRIGGER,
  target?: number,
): string {
  const hi = Math.round((trigger > 0 ? trigger : COMPACT_TRIGGER) * 100)
  const lo = Math.round(resolveCompactTarget(trigger, target) * 100)
  const head = r.hardLimit ? '已达 90% 硬上限，已同步压缩并继续本轮 · ' : ''
  const body =
    r.mode === 'model-summary' || r.mode === 'extractive'
      ? `已压缩上下文 · ${r.olderCount ?? r.dropped} 条较早消息 → 摘要 · 上下文 ${fmtCount(r.before)} → ${fmtCount(r.after)} tokens`
      : `已压缩 ${r.dropped} 条工具结果 · 上下文 ${fmtCount(r.before)} → ${fmtCount(r.after)} tokens`
  return `${head}${body}（上限 ${fmtCount(cap)}，触发 ${hi}% → 目标 ${lo}%）`
}

/**
 * Compress: trim the oldest tool-result bodies to a note, keeping the role marker.
 *
 * Already-compacted messages are SKIPPED, which is what makes repeated compaction
 * make progress: taking "the first `maxDrop` tool messages" every time re-marked
 * the same ones, freed nothing, and left the threshold exceeded for the rest of the
 * run. The role marker stays because the wire format pairs each tool result with
 * the call that produced it.
 *
 * Prefer `compactToTarget` for real passes — this helper stays for tests and for
 * callers that want a bounded incremental drop.
 */
export function compact(messages: LlmMessage[], maxDrop = 3): LlmMessage[] {
  const out: LlmMessage[] = []
  let dropped = 0
  for (const m of messages) {
    if (dropped < maxDrop && m.role === 'tool' && m.content !== COMPACTED) {
      out.push({ ...m, content: COMPACTED })
      dropped++
    } else {
      out.push(m)
    }
  }
  return out
}
