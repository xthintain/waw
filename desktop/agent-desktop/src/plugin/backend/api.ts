/**
 * The plugin API — everything a UI plugin is handed, and nothing else.
 *
 * Ported from `tui/src/plugin/api.ts` (the TUI backend). The contract — a
 * default-export factory called once with `api`, mount/status/unmount, servers,
 * tools, modules — is unchanged; only the UI kit differs, because a desktop
 * window has DOM React where the terminal had ink:
 *
 *   ink Box/Text  →  div/span with the same layout-ish props
 *   h / hooks     →  the same React primitives, passed as values (a `.mjs`
 *                    plugin has no node_modules above it, so it cannot import)
 *
 * Where an interface had to change to compile in a browser, it changed HERE
 * (the frontend seam), never in the loader/host/model behind it — the backend
 * stays a faithful copy of the TUI's.
 */
import { createElement, useEffect, useRef, useState } from 'react'
import type { CSSProperties, ReactElement, ReactNode } from 'react'
import type { PluginHost } from './host'
import type { MountRequest, PluginLifecycle, ServerRow } from './model'
import type { ServerDraft } from './server-draft'
import type { ModuleHandle } from './module-handle'
import type { ToolHandle } from './tool-handle'
import type { PluginCssControl, PluginUiControl } from './ui-controls'

/** What a plugin passes to `Box` — a div with the knobs a panel realistically needs. */
export interface BoxProps {
  width?: number | string
  height?: number | string
  flexDirection?: CSSProperties['flexDirection']
  alignItems?: CSSProperties['alignItems']
  justifyContent?: CSSProperties['justifyContent']
  padding?: number | string
  marginTop?: number
  marginBottom?: number
  border?: string
  borderRadius?: number
  background?: string
  children?: ReactNode
}

/** What a plugin passes to `Text` — a span with the knobs text realistically needs. */
export interface TextProps {
  color?: string
  bold?: boolean
  dim?: boolean
  children?: ReactNode
}

/** The DOM/React surface a plugin builds its UI from. */
export interface PluginUIKit {
  /** The div primitive (was ink's Box). */
  Box: (props: BoxProps) => ReactElement
  /** The text primitive (was ink's Text). */
  Text: (props: TextProps) => ReactElement
  /** React's `createElement` — a `.mjs` plugin has no JSX. */
  h: typeof createElement
  useState: typeof useState
  useEffect: typeof useEffect
  useRef: typeof useRef
}

/**
 * What this process can actually honor on `api`.
 *
 * Desktop evaluates the same `.plugin.mjs` twice: tui-host (tools/modules/servers)
 * and the browser (ui/extras). Authors branch on these flags.
 */
export interface PluginCapabilities {
  tools: boolean
  modules: boolean
  servers: boolean
  ui: boolean
  extras: boolean
}

export interface PluginSettingsHandle {
  /** One stored value, or undefined when the user never set it. */
  get<T = unknown>(fieldId: string): T | undefined
  /** The whole record (a fresh object; safe to read but not to mutate). */
  all(): Record<string, unknown>
  /** Persist one value; fires the same change signal Settings uses. */
  set(fieldId: string, value: unknown): void
  /** Called with the new record after any change, in any window. */
  subscribe(listener: (values: Record<string, unknown>) => void): () => void
}

/**
 * Must match `PLUGIN_API_CONTRACT` in `tui/src/plugin/api.ts`. The same
 * `.plugin.mjs` runs in both runtimes; a mismatch is shown instead of silently
 * loading a file the other half cannot honor.
 */
export const PLUGIN_API_CONTRACT = 'waw-plugin/1'

export interface PluginApi {
  /** The API identity, so a plugin can tell which runtime it is talking to. */
  readonly contract: string
  /** The name this plugin was loaded from (its file, without the extension). */
  readonly name: string
  /** Which halves of the contract this process wires for real. */
  readonly capabilities: PluginCapabilities
  /**
   * Build UI from this — no imports needed in the plugin file — and override
   * the shell: `replace` / `wrap` / `before` / `after` / `hide` any slot from
   * `ui.slots()`.
   */
  readonly ui: PluginUIKit & PluginUiControl
  /** Plugin-owned stylesheets and theme variables. Removed with the plugin. */
  readonly css: PluginCssControl
  /**
   * The plugin's own persisted settings — the same record its settings section
   * writes. Read this on startup (`onChange` is not replayed) and use it to gate
   * UI/CSS with `{ when: … }`.
   */
  readonly settings: PluginSettingsHandle
  /** Claim a UI surface. */
  mount(req: MountRequest): void
  /** Open a surface it mounted earlier (e.g. the same overlay a second time). */
  open(uiId: string): void
  /** Close a surface without losing its render/state. */
  close(uiId: string): void
  /** Self-report a lifecycle transition (and any child PIDs it owns). */
  status(uiId: string, lifecycle: PluginLifecycle, pids?: number[]): void
  /** Drop a surface it mounted earlier. */
  unmount(uiId: string): void
  /** The ecosystem's servers, as the registry draws them. Read-only. */
  servers(): ServerRow[]
  /**
   * Declare a tool server this plugin brings with it, so its tools can be found
   * by `tool::search` and loaded by `tool::load` like any other plugin's.
   */
  addServer(draft: ServerDraft & { autoLoad?: boolean }): Promise<{ ok: boolean; reason?: string }>
  /**
   * Declare tools whose implementation is a function in THIS file.
   *
   * The counterpart to `addServer`, and usually the one a plugin wants: no second
   * program, no child process, no protocol. The tools it registers are ordinary
   * ones — searched, loaded, gated, listed and switched off like any other.
   */
  tools: ToolHandle
  /**
   * The running program's modules: what exists, what is on, and where a stage
   * may be placed.
   */
  modules: ModuleHandle
}

/** The Box/Text pair, implemented for the browser. */
const ui: PluginUIKit = {
  Box: ({ children, ...rest }: BoxProps) =>
    createElement(
      'div',
      {
        style: {
          display: 'flex',
          flexDirection: rest.flexDirection ?? 'column',
          alignItems: rest.alignItems,
          justifyContent: rest.justifyContent,
          width: rest.width,
          height: rest.height,
          padding: rest.padding,
          marginTop: rest.marginTop,
          marginBottom: rest.marginBottom,
          border: rest.border,
          borderRadius: rest.borderRadius,
          background: rest.background,
        },
      },
      children,
    ),
  Text: ({ children, color, bold, dim }: TextProps) =>
    createElement(
      'span',
      {
        style: {
          color,
          fontWeight: bold ? 600 : undefined,
          opacity: dim ? 0.6 : undefined,
        },
      },
      children,
    ),
  h: createElement,
  useState,
  useEffect,
  useRef,
}

const DEFAULT_CAPS: PluginCapabilities = {
  tools: false,
  modules: false,
  servers: false,
  ui: true,
  extras: true,
}

const EMPTY_UI_CONTROL: PluginUiControl = {
  slots: () => [],
  replace: () => () => {},
  before: () => () => {},
  after: () => () => {},
  wrap: () => () => {},
  hide: () => () => {},
}

const EMPTY_CSS_CONTROL: PluginCssControl = {
  add: () => () => {},
  set: () => {},
  remove: () => {},
  tokens: () => {},
}

const EMPTY_SETTINGS: PluginSettingsHandle = {
  get: () => undefined,
  all: () => ({}),
  set: () => {},
  subscribe: () => () => {},
}

/** Build the API one plugin talks to. */
export function createPluginApi(deps: {
  name: string
  host: PluginHost
  servers: () => ServerRow[]
  addServer: (
    draft: ServerDraft & { autoLoad?: boolean },
  ) => Promise<{ ok: boolean; reason?: string }>
  tools: ToolHandle
  modules: ModuleHandle
  capabilities?: Partial<PluginCapabilities>
  /** Browser-only extension points; omitted by tests and non-UI hosts. */
  uiControl?: PluginUiControl
  css?: PluginCssControl
  settings?: PluginSettingsHandle
}): PluginApi {
  return {
    contract: PLUGIN_API_CONTRACT,
    name: deps.name,
    capabilities: { ...DEFAULT_CAPS, ...deps.capabilities },
    ui: { ...ui, ...(deps.uiControl ?? EMPTY_UI_CONTROL) },
    css: deps.css ?? EMPTY_CSS_CONTROL,
    settings: deps.settings ?? EMPTY_SETTINGS,
    mount: (req) => deps.host.mount(req),
    open: (uiId) => deps.host.open(uiId),
    close: (uiId) => deps.host.close(uiId),
    status: (uiId, lifecycle, pids) => deps.host.status(uiId, lifecycle, pids),
    unmount: (uiId) => deps.host.unmount(uiId),
    servers: () => deps.servers(),
    addServer: (draft) => deps.addServer(draft),
    tools: deps.tools,
    modules: deps.modules,
  }
}
