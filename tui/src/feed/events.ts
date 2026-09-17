import type { StreamBlock, AgentState, TopMetrics, HitlData } from '../ui-state/model.js'
import type { PluginLifecycle, MountRequest, ServerRow, ServerState } from '../plugin/model.js'

/**
 * The unified event contract between the agent kernel and the TUI frontend.
 * Every transition the kernel can report — stream blocks, agent state, metrics,
 * HITL prompts, and plugin lifecycle — is a discriminated union member, so the
 * feed subject and the reducer mapper handle them uniformly.
 */
export type AgentEvent =
  | { type: 'block'; block: StreamBlock }
  | { type: 'state'; state: AgentState }
  | { type: 'metrics'; metrics: Partial<TopMetrics> }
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
