import { boundRootFor } from './session-workspace.js'
import type { TuiTaskOrigin } from '@waw/shared-types'
import type { ToolContext, ToolSurfaceView } from './types.js'

/**
 * The context ONE tool call runs in.
 *
 * Built per call, and the workspace root is looked up LIVE rather than copied
 * from the run's start: a conversation's root can change mid-turn
 * (`workspace::switch`, a project moved in the sidebar), and a tool that kept
 * the stale root would read or write the previous directory while the tool
 * result claimed success. The executor's edit ledger and every consumer of
 * `ctx.workspaceRoot` read the same value, so they cannot disagree either.
 */
export function buildToolContext(input: {
  sessionId?: string
  signal: AbortSignal
  /** The root the run started with; the fallback for an unbound conversation. */
  runWorkspaceRoot: string
  surface?: ToolSurfaceView
  onSessionTitle?: (title: string) => void
  /** The mechanism run that owns this call, when it is a nested workflow unit. */
  origin?: TuiTaskOrigin
  /** Overridable so a caller that already numbered its request keeps it. */
  requestId?: string
}): ToolContext {
  return {
    requestId: input.requestId ?? `run-${Date.now()}`,
    signal: input.signal,
    workspaceRoot: boundRootFor(input.sessionId, input.runWorkspaceRoot),
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    ...(input.origin ? { origin: input.origin } : {}),
    ...(input.surface ? { toolSurface: input.surface } : {}),
    ...(input.onSessionTitle ? { onSessionTitle: input.onSessionTitle } : {}),
  }
}
