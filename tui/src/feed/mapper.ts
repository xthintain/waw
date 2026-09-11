import type { AppAction } from '../ui-state/reducer.js'
import type { PluginHost } from '../plugin/host.js'
import type { AgentEvent } from './events.js'

/**
 * Pure event → reducer/plugin mapping. Every `AgentEvent` the feed emits is
 * translated into an `AppAction` (or a direct `PluginHost` call), so the kernel
 * contract stays decoupled from the reducer's action shape.
 */
export function mapAgentEvent(
  e: AgentEvent,
  dispatch: (a: AppAction) => void,
  host: PluginHost,
): void {
  switch (e.type) {
    case 'block':
      dispatch({ type: 'append', block: e.block })
      break
    case 'state':
      dispatch({ type: 'setAgentState', state: e.state })
      break
    case 'metrics':
      dispatch({ type: 'setMetrics', metrics: e.metrics })
      break
    case 'hitl':
      dispatch({ type: 'setHitl', hitl: { id: e.id, prompt: e.prompt, suggest: e.suggest } })
      break
    case 'hitlDone':
      dispatch({ type: 'clearHitl', id: e.id })
      break
    case 'pluginMount':
      host.mount(e.request)
      break
    case 'pluginStatus':
      host.status(e.uiId, e.lifecycle, e.pids)
      break
    case 'pluginUnmount':
      host.unmount(e.uiId)
      break
  }
}
