import { estimateMessageTokens } from '../agent/context.js'

import type { Feed } from './types.js'

import type { FeedCtx } from './api-context.js'

export function coreApi(ctx: FeedCtx): Pick<Feed, 'metrics' | 'contextStats' | 'subscribe'> {
  return {
    metrics() {
      const state = ctx.activeState()
      // The values the ctx.kernel will ACTUALLY use (config, not a UI default).
      return {
        model: state?.model ?? ctx.cfg.llm.model,
        reasoning: state?.reasoning ?? ctx.effort,
        ctxCap: ctx.cfg.llm.contextTokens,
        ctxUsed: estimateMessageTokens(state?.history ?? []),
        compactAt: Math.round(ctx.runtime.compactThreshold * 100),
      }
    },
    contextStats() {
      const state = ctx.activeState() ?? ctx.EMPTY_STATE
      return state.lastStats ?? ctx.statsSnapshot(state)
    },
    subscribe(cb) {
      ctx.subs.add(cb)
      // Late subscribers (and anyone reading only the event stream) still get the
      // real config values; the App already seeded its first frame via `metrics()`.
      // Regression: the chip used to show a hard-coded `reasoning: medium`, which
      // hid the fact that config defaulted to `off`.
      const state = ctx.activeState() ?? ctx.EMPTY_STATE
      cb({
        type: 'metrics',
        metrics: {
          model: state.model ?? ctx.cfg.llm.model,
          reasoning: state.reasoning ?? ctx.effort,
          ctxCap: ctx.cfg.llm.contextTokens,
          ctxUsed: estimateMessageTokens(state.history),
          compactAt: Math.round(ctx.runtime.compactThreshold * 100),
        },
      })
      const stats = ctx.statsSnapshot(state)
      state.lastStats = stats
      cb({ type: 'context_stats', sessionId: ctx.activeId ?? undefined, ...stats })
      return () => ctx.subs.delete(cb)
    },
  }
}
