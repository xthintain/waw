import type { StreamBlock, AgentState, TopMetrics } from '../ui-state/model.js'
import type { PluginLifecycle, MountRequest } from '../plugin/model.js'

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
  | { type: 'hitl'; id: string; prompt: string; suggest?: string }
  | { type: 'hitlDone'; id: string }
  | { type: 'pluginMount'; request: MountRequest }
  | { type: 'pluginStatus'; uiId: string; lifecycle: PluginLifecycle; pids?: number[] }
  | { type: 'pluginUnmount'; uiId: string }
