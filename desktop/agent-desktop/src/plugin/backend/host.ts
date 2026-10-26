import { registerUI, removeUI } from './render-registry'
import { mountSurface, patchSurface, unmountSurface } from './surface-store'
import type { MountRequest, PluginLifecycle } from './model'

/**
 * The plugin host — the seam a plugin talks to at runtime.
 *
 * Ported from `tui/src/plugin/host.ts`: deliberately thin — registers the UI
 * render and records what the plugin reports (lifecycle + child PIDs). The host
 * never watches the plugin; it only renders what the plugin says about itself.
 * The TUI dispatches into its reducer; the desktop writes into `surface-store`.
 */
export interface PluginHost {
  /** Claim a UI surface. Registers the render and records the slot. */
  mount(req: MountRequest): void
  /** Self-report a lifecycle transition (+ optional new child PIDs). */
  status(uiId: string, lifecycle: PluginLifecycle, pids?: number[]): void
  /** Drop a UI: remove its render and its record. */
  unmount(uiId: string): void
  /** Open a UI in its slot. */
  open(uiId: string): void
  /** Close a UI in its slot. */
  close(uiId: string): void
  /** A bound close callback, for a plugin UI's `ctx.close`. */
  closeOf(uiId: string): () => void
}

export function createPluginHost(): PluginHost {
  return {
    mount(req) {
      registerUI(req.uiId, req.render)
      mountSurface({
        uiId: req.uiId,
        plugin: req.plugin,
        title: req.title,
        slot: req.slot,
        edge: req.edge,
        key: req.key,
        lifecycle: req.lifecycle,
        pids: req.pids ?? [],
        // Closed unless the caller asked. Boot-time `mount` used to open every
        // panel into the left rail, so a plugin's status block landed on the
        // main page. Configuration belongs in settingsSection; a panel shows
        // when a command (or `open`) asks for it.
        open: req.open === true,
        ...(req.size ? { size: req.size } : {}),
      })
    },
    status(uiId, lifecycle, pids) {
      patchSurface(uiId, { lifecycle, ...(pids !== undefined ? { pids } : {}) })
    },
    unmount(uiId) {
      removeUI(uiId)
      unmountSurface(uiId)
    },
    open(uiId) {
      patchSurface(uiId, { open: true })
    },
    close(uiId) {
      patchSurface(uiId, { open: false })
    },
    closeOf(uiId) {
      return () => patchSurface(uiId, { open: false })
    },
  }
}
