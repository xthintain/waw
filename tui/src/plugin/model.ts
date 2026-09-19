import type { ReactNode } from 'react'

/**
 * Plugin UI contract types. A plugin is a first-class session: it mounts its
 * own UI into a slot, and — because the host does NOT watch it — the contract
 * requires the plugin to report its own lifecycle and the child PIDs it owns.
 * The host renders exactly what the plugin reports.
 */

/** Plugin-reported lifecycle. The plugin is the single source of truth about itself. */
export type PluginLifecycle = 'boot' | 'active' | 'done' | 'error'

/** The layout slot a plugin UI mounts into. */
export type PluginSlot = 'panel' | 'topbar' | 'overlay'

/** The edge a `panel` UI docks to (mirrors the layout-model Edge). */
export type PluginEdge = 'left' | 'right' | 'bottom'

/** Context a plugin UI receives at render time. */
export interface PluginUICtx {
  lifecycle: PluginLifecycle
  pids: number[]
  /** Ask the host to close this UI (close the overlay / undock the pane / hide the widget). */
  close: () => void
}

/** A render function a plugin provides for one UI surface. */
export type PluginUIRender = (ctx: PluginUICtx) => ReactNode

/**
 * Serializable slot description for one mounted UI. The render function is NOT
 * part of this — it lives in the registry so the reducer stays pure/testable.
 */
export interface MountedUI {
  uiId: string
  /** The owning plugin name (a plugin may claim several UIs). */
  plugin: string
  title: string
  slot: PluginSlot
  /** Only meaningful when `slot === 'panel'`. */
  edge?: PluginEdge
  /** Keybinding hint (e.g. 'ctrl+d') — advisory; opening is via registry/palette. */
  key?: string
  lifecycle: PluginLifecycle
  pids: number[]
}

/** Reserved uiId for the built-in `/plugins` registry overlay (its render is registered by the app). */
export const PLUGIN_REGISTRY_UI = '__plugins__'

/** What a plugin passes to `host.mount()` to claim a UI surface. */
export interface MountRequest {
  uiId: string
  plugin: string
  title: string
  slot: PluginSlot
  edge?: PluginEdge
  key?: string
  render: PluginUIRender
  lifecycle: PluginLifecycle
  pids?: number[]
}
