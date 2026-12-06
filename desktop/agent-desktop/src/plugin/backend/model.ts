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
export type PluginSlot = 'panel' | 'topbar' | 'overlay' | 'action'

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
  /**
   * Paint into the slot now. Omitted means registered but closed.
   * A factory that mounts at boot must not redecorate the sidebar; a command
   * the user just ran passes `open: true`.
   */
  open?: boolean
  /**
   * Overlay width class. `sm` is the historical 480px; a gallery asks for `lg`.
   * Ignored for non-overlay slots.
   */
  size?: 'sm' | 'md' | 'lg'
}

/**
 * Where a tool server is in its life. Deliberately its own union rather than
 * `PluginLifecycle`: a plugin that mounts UI reports `boot` (it is starting up
 * its surface), whereas a plain tool server is `idle` (declared, process not
 * started). Conflating them would make the registry print one as the other.
 */
export type ServerState = 'idle' | 'active' | 'done' | 'error'

/**
 * One TOOL server, as the registry renders it.
 *
 * Declared here rather than imported from the plugin hub: this module is the
 * host's view of plugins, and the hub is the ecosystem's own module — the host
 * must not depend on it (the same structural-view rule `tool-surface.ts` uses
 * for the built-in side). The hub's `ServerStatus` satisfies this without
 * knowing about it.
 */
export interface ServerRow {
  id: string
  name: string
  transport: string
  state: ServerState
  /** How many tools it contributed. */
  toolCount: number
  pids: number[]
  enabled: boolean
  origin: string
  /** Why it failed, when `state === 'error'`. */
  error?: string
}

/**
 * One plugin FILE, as the loader sees it.
 *
 * A plugin file can be off in a way a mounted UI cannot express: it is not
 * imported, so it mounted nothing, so it has no `MountedUI` and no server row.
 * That is exactly the state that used to be invisible — and a switch whose "off"
 * state cannot be seen is a switch that cannot be turned back on.
 *
 * Declared here rather than imported from the loader for the standing reason:
 * this module is the host's view, and the loader is the host's own machinery
 * only in the sense that the host drives it — a structural shape keeps the two
 * from having to name each other.
 */
export interface PluginFileRow {
  name: string
  state: 'loaded' | 'disabled' | 'failed'
  /** Why it is `failed`, or what the loader has to say about it. */
  reason?: string
}

/**
 * One row of the `/plugins` registry.
 *
 * The screen has THREE sections (mounted UIs, then off/failed plugin files, then
 * tool servers) but the cursor walks it as ONE list, so a row has to say which
 * section it came from: that is the only thing that decides whether `d` / `x` /
 * `r` can act on it, and the only thing that makes the refusal reasons mean
 * anything.
 */
export type RegistryRow =
  | { kind: 'ui'; ui: MountedUI }
  | { kind: 'file'; file: PluginFileRow }
  | { kind: 'server'; server: ServerRow }
