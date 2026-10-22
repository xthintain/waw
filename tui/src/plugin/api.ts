/**
 * The plugin API — everything a UI plugin is handed, and nothing else.
 *
 * A plugin is a MODULE the host loads at boot, and it lives in the user's own
 * config directory (`<configDir>/plugins/`), not inside this package. So it
 * cannot `import 'ink'` or `import 'react'` and hope to resolve: there is no
 * `node_modules` above it. The host therefore hands over the UI kit — React's
 * `createElement` and the ink primitives, plus the three hooks a panel
 * realistically needs — as plain values. A plugin file can then be a single
 * dependency-free `.mjs`, which is what the examples are.
 *
 * The API is deliberately READ-ONLY about the ecosystem: a plugin may mount its
 * own surfaces, report its own lifecycle, look at the server list, and declare a
 * server it brings with it. It cannot remove or toggle other plugins — that is
 * the user's call, made from the registry.
 */
import { Box, Text } from 'ink'
import { createElement, useEffect, useRef, useState } from 'react'
import type { PluginHost } from './host.js'
import type { MountRequest, PluginLifecycle, ServerRow } from './model.js'
import type { ServerDraft } from './server-draft.js'
import type { ModuleHandle } from './module-handle.js'
import type { ToolHandle } from './tool-handle.js'

/** The ink/React surface a plugin builds its UI from. */
export interface PluginUIKit {
  /** ink's box primitive. */
  Box: typeof Box
  /** ink's text primitive. */
  Text: typeof Text
  /** React's `createElement` — a `.mjs` plugin has no JSX. */
  h: typeof createElement
  useState: typeof useState
  useEffect: typeof useEffect
  useRef: typeof useRef
}

/**
 * What this process can actually honor on `api`.
 *
 * Desktop splits kernel (host) and UI (browser): the same `.plugin.mjs` is
 * evaluated twice with different capabilities. Authors branch on these flags
 * instead of treating a refused register as a broken install.
 */
export interface PluginCapabilities {
  tools: boolean
  modules: boolean
  servers: boolean
  ui: boolean
  extras: boolean
}

export interface PluginApi {
  /** The name this plugin was loaded from (its file, without the extension). */
  readonly name: string
  /** Which halves of the contract this process wires for real. */
  readonly capabilities: PluginCapabilities
  /** Build UI from this — no imports needed in the plugin file. */
  readonly ui: PluginUIKit
  /** Claim a UI surface. */
  mount(req: MountRequest): void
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
   *
   * This is the handle that makes a plugin part of the pipeline rather than a
   * terminal beside it — before it, a plugin could draw a panel and offer tools,
   * but could not sit between the LLM's stream and the screen.
   */
  modules: ModuleHandle
}

const DEFAULT_CAPS: PluginCapabilities = {
  tools: true,
  modules: true,
  servers: true,
  ui: true,
  extras: false,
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
}): PluginApi {
  return {
    name: deps.name,
    capabilities: { ...DEFAULT_CAPS, ...deps.capabilities },
    ui: { Box, Text, h: createElement, useState, useEffect, useRef },
    mount: (req) => deps.host.mount(req),
    status: (uiId, lifecycle, pids) => deps.host.status(uiId, lifecycle, pids),
    unmount: (uiId) => deps.host.unmount(uiId),
    servers: () => deps.servers(),
    addServer: (draft) => deps.addServer(draft),
    tools: deps.tools,
    modules: deps.modules,
  }
}
