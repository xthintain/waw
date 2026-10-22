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
    case 'context_stats':
      dispatch({
        type: 'setMetrics',
        metrics: {
          ctxUsed: e.usedTokens,
          ctxCap: e.limitTokens,
          compactAt:
            e.limitTokens > 0 ? Math.round((e.thresholdTokens / e.limitTokens) * 100) : undefined,
          compressed: e.compressed,
          compressing: e.compressing ?? false,
        },
      })
      break
    case 'hitl': {
      const { type: _type, ...hitl } = e
      dispatch({ type: 'setHitl', hitl })
      break
    }
    case 'hitlDone':
      dispatch({ type: 'clearHitl', id: e.id })
      break
    case 'pluginMount':
      host.mount(e.request)
      break
    case 'pluginStatus':
      // A tool server reports its whole row (it has no UI surface to mount, so
      // `host.status` — which addresses a mounted UI — cannot carry it).
      if (e.server) dispatch({ type: 'pluginServer', server: e.server })
      else host.status(e.uiId, e.lifecycle, e.pids)
      break
    case 'pluginServers':
      dispatch({ type: 'pluginServers', servers: e.servers })
      break
    case 'pluginUnmount':
      host.unmount(e.uiId)
      break
  }
}
