import type { AppAction } from '../ui-state/reducer.js'
import type { MountRequest, PluginLifecycle } from './model.js'
import { registerUI, removeUI } from './registry.js'

export type AppDispatch = (a: AppAction) => void

/**
 * The plugin host — the seam a plugin talks to at runtime. It is deliberately
 * thin: it registers the UI render and forwards the plugin's self-reported
 * state to the reducer. The host never watches the plugin; it only records
 * what the plugin reports (lifecycle + child PIDs) and renders it back.
 */
export interface PluginHost {
  /** Claim a UI surface. Registers the render and reports the slot to the reducer. */
  mount(req: MountRequest): void
  /** Self-report a lifecycle transition (+ optional new child PIDs). */
  status(uiId: string, lifecycle: PluginLifecycle, pids?: number[]): void
  /** Drop a UI: remove its render and its slot registration. */
  unmount(uiId: string): void
  /** Open a UI in its slot (overlay → fullscreen, panel → dock, topbar → show). */
  open(uiId: string): void
  /** Close a UI in its slot. */
  close(uiId: string): void
  /** A bound close callback, for a plugin UI's `ctx.close`. */
  closeOf(uiId: string): () => void
}

export function createPluginHost(dispatch: AppDispatch): PluginHost {
  return {
    mount(req) {
      registerUI(req.uiId, req.render)
      dispatch({
        type: 'pluginMount',
        ui: {
          uiId: req.uiId,
          plugin: req.plugin,
          title: req.title,
          slot: req.slot,
          edge: req.edge,
          key: req.key,
          lifecycle: req.lifecycle,
          pids: req.pids ?? [],
        },
      })
    },
    status(uiId, lifecycle, pids) {
      dispatch({ type: 'pluginStatus', uiId, lifecycle, ...(pids !== undefined ? { pids } : {}) })
    },
    unmount(uiId) {
      removeUI(uiId)
      dispatch({ type: 'pluginUnmount', uiId })
    },
    open(uiId) {
      dispatch({ type: 'pluginOpen', uiId })
    },
    close(uiId) {
      dispatch({ type: 'pluginClose', uiId })
    },
    closeOf(uiId) {
      return () => dispatch({ type: 'pluginClose', uiId })
    },
  }
}

/**
 * Headless host for http-host / desktop: kernel plugins still call mount/status,
 * but there is no Ink reducer — UI half runs in the browser against the same file.
 */
export function createHeadlessPluginHost(): PluginHost {
  return {
    mount() {
      /* UI surfaces are claimed on the desktop FE half */
    },
    status() {
      /* no lifecycle chrome without Ink */
    },
    unmount() {
      /* nothing registered */
    },
    open() {},
    close() {},
    closeOf() {
      return () => {}
    },
  }
}
