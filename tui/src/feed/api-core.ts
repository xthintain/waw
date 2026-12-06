import type { Feed } from './types.js'

import type { FeedCtx } from './api-context.js'

export function coreApi(ctx: FeedCtx): Pick<Feed, 'metrics' | 'contextStats' | 'subscribe'> {
  return {
    metrics() {
      const state = ctx.activeState()
      const ctxUsed = state
        ? (state.lastStats?.usedTokens ?? ctx.statsSnapshot(state).usedTokens)
        : 0
      // The values the ctx.kernel will ACTUALLY use (config, not a UI default).
      return {
        model: state?.model ?? ctx.cfg.llm.model,
        reasoning: state?.reasoning ?? ctx.effort,
        ctxCap: ctx.cfg.llm.contextTokens,
        ctxUsed,
        compactAt: Math.round(ctx.runtime.compactThreshold * 100),
      }
    },
    contextStats() {
      const state = ctx.activeState()
      // A snapshot describes a conversation. With none open there is nothing to
      // describe; returning the empty placeholder's numbers let a client file
      // them under whatever conversation it happened to be showing.
      if (!state) return null
      return state.lastStats ?? ctx.statsSnapshot(state)
    },
    subscribe(cb) {
      ctx.subs.add(cb)
      // Late subscribers (and anyone reading only the event stream) still get the
      // real config values; the App already seeded its first frame via `metrics()`.
      // Regression: the chip used to show a hard-coded `reasoning: medium`, which
      // hid the fact that config defaulted to `off`.
      const state = ctx.activeState()
      const sid = state ? (ctx.activeId ?? undefined) : undefined
      const stats = state ? (state.lastStats ?? ctx.statsSnapshot(state)) : null
      if (state && stats && !state.lastStats) state.lastStats = stats
      cb({
        type: 'metrics',
        ...(sid ? { sessionId: sid } : {}),
        metrics: {
          model: state?.model ?? ctx.cfg.llm.model,
          reasoning: state?.reasoning ?? ctx.effort,
          ctxCap: ctx.cfg.llm.contextTokens,
          // The fill level belongs to a conversation. Without one open the
          // frame still carries the global config, but no usage.
          ...(stats ? { ctxUsed: stats.usedTokens } : {}),
          compactAt: Math.round(ctx.runtime.compactThreshold * 100),
        },
      })
      if (!state || !stats) return () => ctx.subs.delete(cb)
      cb({ type: 'context_stats', sessionId: sid, ...stats })
      return () => ctx.subs.delete(cb)
    },
  }
}
