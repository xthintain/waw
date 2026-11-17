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

/** Reserved uiId for the built-in `/config` panel. Same rule: a built-in surface. */
export const CONFIG_UI = '__config__'

/** Reserved uiId for the built-in `/model` picker — the other half of the pair. */
export const MODEL_UI = '__model__'

/**
 * Reserved uiId for the built-in `/modules` panel.
 *
 * The module set is what the program is MADE of, so it needs a surface like the
 * others — and more than the others it needs one, because the set now comes from
 * a plugin a user can edit, and nothing else in the UI can say which set is in
 * force.
 */
export const MODULES_UI = '__modules__'

/**
 * Reserved uiId for the built-in `/tools` inventory.
 *
 * It is an OVERLAY like its siblings, and that is the point: `/tools` used to
 * dock a right-hand PANE, which meant reading a list of the session's tools
 * permanently redecorated the layout — the pane was written to `layout.json`,
 * so the next launch opened on a tool list instead of the welcome card, and the
 * home screen kept a panel nobody had asked for. A slash command that answers a
 * question must not rearrange the screen (Q74: the layout is the user's).
 *
 * The PANE for a tool inventory still exists as a rendering path — a plugin can
 * mount one, and a hand-written `layout.json` can name one — but nothing docks
 * it on the user's behalf any more.
 */
export const TOOLS_UI = '__tools__'

/**
 * Reserved uiId for the built-in `/resume` picker.
 *
 * An OVERLAY like its siblings, not a pane and not a line in the transcript.
 * The transcript version could be read but never operated: nothing on it owned
 * a cursor, so its only affordance was typing the UUID back. A transient
 * surface answers a question without rearranging the layout (docs/tui.md), and
 * it has the whole frame's height for titles, ages and directories rather than
 * the palette's fixed six rows.
 */
export const SESSIONS_UI = '__sessions__'

/**
 * Reserved uiId for the plugin-authoring help, opened from `/plugins` with `h`.
 *
 * Reserved rather than a plugin's own surface because it is help ABOUT plugins:
 * a plugin that had to be loaded to explain how to load plugins would be exactly
 * the wrong thing to rely on.
 */
export const PLUGIN_HELP_UI = '__plugin-help__'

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
  /** `skill` for an installed skill book (zero tools), `mcp` for everything else. */
  kind?: 'mcp' | 'skill'
  description?: string
  /** Provenance of a skill book. `builtin` ships with the program. */
  source?: 'github' | 'clawhub' | 'builtin'
  ref?: string
  /** How many files the book holds — what the UI shows instead of a tool count. */
  files?: number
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

/**
 * The registry's rows in CURSOR ORDER: mounted UIs, then plugin files that are
 * NOT loaded, then the tool servers.
 *
 * Defined once, here, because two sides need it and they must agree exactly —
 * the reducer resolves the row under the cursor while the component highlights
 * it. An ordering rule written twice is a cursor that acts on the row above the
 * highlighted one, which is worse than either copy being wrong on its own.
 *
 * A LOADED file contributes no row of its own: whatever it did is already on
 * screen as its mounted UI and/or its server, and a second row for the same
 * plugin would offer a second identity to act on.
 */
export function registryRows(
  plugins: Record<string, MountedUI>,
  servers: readonly ServerRow[] = [],
  files: readonly PluginFileRow[] = [],
): RegistryRow[] {
  const rows: RegistryRow[] = Object.values(plugins).map((ui) => ({ kind: 'ui', ui }))
  for (const file of files) if (file.state !== 'loaded') rows.push({ kind: 'file', file })
  for (const server of servers) rows.push({ kind: 'server', server })
  return rows
}
