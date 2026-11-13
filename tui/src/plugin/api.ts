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

/**
 * Contribute a prompt section.
 *
 * A section is a named block of instructions the prompt pipeline may include. The
 * `prompt` module owns `agents`; a plugin adds its own id (and, if it wants the
 * section gated by a switch, declares a module whose `owns.promptSections` names
 * it). Passing `null` removes it — which is what unload does anyway, but a plugin
 * that only wants its block on during a task needs the explicit form.
 */
export interface PluginPromptHandle {
  section(id: string, text: string | null): { ok: boolean; reason?: string }
  sections(): Record<string, string>
}

/**
 * A plugin's own key/value store.
 *
 * Per plugin, in the plugin directory, so state survives a restart without a
 * plugin having to find or own a path. JSON values only: this is a configuration
 * shelf, not a database.
 */
export interface PluginStoreHandle {
  get<T = unknown>(key: string): Promise<T | undefined>
  set(key: string, value: unknown): Promise<{ ok: boolean; reason?: string }>
  delete(key: string): Promise<void>
  all(): Promise<Record<string, unknown>>
}

/**
 * Timers the host clears on unload.
 *
 * A plugin that schedules work must not keep firing after it is switched off. The
 * host tracks every timer made here and clears them when the plugin unloads, so
 * this is the RIGHT way to be periodic — a bare `setInterval` in a plugin file
 * outlives the plugin.
 */
export interface PluginTimers {
  timeout(fn: () => void, ms: number): () => void
  interval(fn: () => void, ms: number): () => void
}

/** The agent's event stream, as a plugin sees it. */
export interface PluginEvents {
  /**
   * Observe events. `type` is the event's `type` field (`'block'`, `'hitl'`, …)
   * or `'*'` for all of them. Returns an unsubscribe function.
   *
   * Observation only: an event handler cannot rewrite what the UI sees. Rewriting
   * is what `eventOut` is for, and that is a pipeline stage with a return value.
   */
  on(type: string, fn: (event: unknown) => void): () => void
}

export interface PluginLlmInfo {
  model: string
  provider?: string
  wireFormat?: string
}

export interface PluginSessionInfo {
  sessionId?: string
  title?: string
  messages: number
}

/** What the host supplies for the non-UI half of the API, per plugin. */
export interface PluginServices {
  prompt: PluginPromptHandle
  store: PluginStoreHandle
  timers: PluginTimers
  events: PluginEvents
  llm?: () => PluginLlmInfo | null
  session?: () => PluginSessionInfo | null
}

/**
 * Identity of the plugin API. The same `.plugin.mjs` is evaluated by two
 * runtimes (this host and the desktop webview); they are built separately, so
 * both advertise this value and refuse to treat the other half's file as
 * compatible when it differs. Bump it when a member changes meaning — adding an
 * optional member does not qualify.
 */
export const PLUGIN_API_CONTRACT = 'waw-plugin/1'

export interface PluginApi {
  /** The API identity, so a plugin can tell which runtime it is talking to. */
  readonly contract: string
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
  /** Contribute prompt sections. */
  prompt: PluginPromptHandle
  /** This plugin's own persisted key/value state. */
  store: PluginStoreHandle
  /** Timers the host clears when the plugin unloads. */
  timers: PluginTimers
  /** The agent's event stream, observation only. */
  events: PluginEvents
  /** Which model this session is running — or `null` when the host has none. */
  llm: { info(): PluginLlmInfo | null }
  /** The current session's identity, for a plugin that labels or indexes it. */
  session: { info(): PluginSessionInfo | null }
}

const DEFAULT_CAPS: PluginCapabilities = {
  tools: true,
  modules: true,
  servers: true,
  ui: true,
  extras: false,
}

/**
 * The honest fallbacks.
 *
 * A plugin should not have to branch on which half of the host it is running in:
 * every member of the API is present, and one the host cannot honour says so
 * instead of throwing. The two exceptions are `timers` (real timers are real
 * timers — the host only adds tracking) and `events` (an unsubscribing no-op is
 * indistinguishable from observing a stream that never emits, which is what a
 * host without a feed has).
 */
const NO_PROMPT: PluginPromptHandle = {
  section: (id) => ({
    ok: false,
    reason: `this host has no prompt pipeline, so section ${id} was not added`,
  }),
  sections: () => ({}),
}

const NO_STORE: PluginStoreHandle = {
  get: async () => undefined,
  set: async () => ({ ok: false, reason: 'this host has no writable plugin directory' }),
  delete: async () => undefined,
  all: async () => ({}),
}

const GLOBAL_TIMERS: PluginTimers = {
  timeout: (fn, ms) => {
    const t = setTimeout(fn, ms)
    // Never hold the process open for a plugin's timer.
    if (typeof t.unref === 'function') t.unref()
    return () => clearTimeout(t)
  },
  interval: (fn, ms) => {
    const t = setInterval(fn, ms)
    if (typeof t.unref === 'function') t.unref()
    return () => clearInterval(t)
  },
}

const NO_EVENTS: PluginEvents = {
  on: () => () => undefined,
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
  /** The non-UI half. Absent members fall back to the honest no-ops above. */
  services?: Partial<PluginServices>
  capabilities?: Partial<PluginCapabilities>
}): PluginApi {
  const services = deps.services ?? {}
  return {
    contract: PLUGIN_API_CONTRACT,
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
    prompt: services.prompt ?? NO_PROMPT,
    store: services.store ?? NO_STORE,
    timers: services.timers ?? GLOBAL_TIMERS,
    events: services.events ?? NO_EVENTS,
    llm: { info: () => services.llm?.() ?? null },
    session: { info: () => services.session?.() ?? null },
  }
}
