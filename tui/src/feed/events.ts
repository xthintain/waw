import type { StreamBlock, AgentState, TopMetrics, HitlData } from '../ui-state/model.js'
import type { PluginLifecycle, MountRequest, ServerRow, ServerState } from '../plugin/model.js'

/**
 * Authoritative context accounting, mirroring the web agent's `context_stats`.
 * `compressing` means a background model summary is in flight; `compressed`
 * means the current history is (partly) represented by a summary.
 */
export interface ContextStats {
  usedTokens: number
  limitTokens: number
  thresholdTokens: number
  compressed: boolean
  compressing?: boolean
  /** Whether the compaction module is live (an off switch is visible, not inferred). */
  enabled?: boolean
  reason?:
    | 'run-start'
    | 'run'
    | 'threshold'
    | 'summary-ready'
    | 'fallback'
    | 'hard-limit'
    | 'manual'
    | 'resume'
    | 'disabled'
}

/**
 * The unified event contract between the agent kernel and the TUI frontend.
 * Every transition the kernel can report — stream blocks, agent state, metrics,
 * HITL prompts, and plugin lifecycle — is a discriminated union member, so the
 * feed subject and the reducer mapper handle them uniformly.
 */
/**
 * Which conversation/run an event belongs to.
 *
 * The host has ONE active run at a time, but the UI can switch sessions while it
 * runs. Without these tags every block was written into whatever session the user
 * happened to be looking at — two conversations visibly merged. The feed stamps
 * the id captured at RUN START (not the current selection), plus a per-run
 * `requestId` so the client can bind and route exactly like the web agent.
 */
type SessionScoped = { sessionId?: string; requestId?: string }

export type AgentEvent = SessionScoped &
  (
    | { type: 'block'; block: StreamBlock }
    | { type: 'state'; state: AgentState }
    | { type: 'metrics'; metrics: Partial<TopMetrics> }
    | ({ type: 'context_stats' } & ContextStats)
    | ({ type: 'hitl' } & HitlData)
    | { type: 'hitlDone'; id: string }
    | { type: 'pluginMount'; request: MountRequest }
    /**
     * A plugin's lifecycle. `uiId`/`lifecycle`/`pids` are the UI-plugin form (a
     * mounted surface reporting on itself); `server` is the TOOL-server form, which
     * has no surface and so carries its whole row — transport, state, tool count.
     *
     * `lifecycle` is the UNION of both vocabularies rather than just the UI one: a
     * mounted UI reports `boot` while a plain server is `idle`, and translating one
     * into the other here would make the event claim something untrue about the
     * plugin (an idle server is not "booting").
     */
    | {
        type: 'pluginStatus'
        uiId: string
        lifecycle: PluginLifecycle
        pids?: number[]
        server?: undefined
      }
    | { type: 'pluginStatus'; uiId: string; lifecycle: ServerState; server: ServerRow }
    | { type: 'pluginUnmount'; uiId: string }
    | { type: 'pluginServers'; servers: ServerRow[] }
  )
