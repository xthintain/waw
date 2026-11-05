/**
 * Run the mechanisms that ship with the program, through the plugin contract.
 *
 * The composition calls this ONCE, before it registers the built-in tool surface,
 * so a mechanism's tools are in the catalogue by the time that surface is checked
 * and before any run can start. Everything a mechanism installs is attributable
 * to it: its module declarations go through the same `PluginModuleBridge` a file
 * plugin's do, its prompt sections are its own, its timers are cancelled when it
 * is unloaded, and its tools are taken back with it.
 *
 * WHAT IS DELIBERATELY MISSING
 *
 * `api.servers` / `api.addServer`: a bundled mechanism is the program's own code,
 * and a tool server it brought would be a second process the composition would
 * have to own. A mechanism that needs one is asking for the file-plugin
 * ecosystem, and the API says so rather than pretending to work.
 *
 * `api.events`: the event stream belongs to the feed, which does not exist yet at
 * this point. A mechanism that needs to watch events gets it from the host the
 * same way the scheduler gets `wake` — a deliberate addition, not a silent no-op
 * that would make a subscription look installed.
 */
import type { PluginHub } from '../plugin-hub/hub.js'
import { createPluginApi } from '../plugin/api.js'
import type { PluginApi, PluginLlmInfo, PluginServices, PluginTimers } from '../plugin/api.js'
import type { PluginHost } from '../plugin/host.js'
import type { ModuleHandle } from '../plugin/module-handle.js'
import type { PluginModuleBridge } from '../plugin/module-bridge.js'
import { toServerRow } from '../plugin/server-row.js'
import type { ToolRegistry } from '../agent/tool-registry.js'
import type { TaskRegistry } from '../agent/task-registry.js'
import type { CallToolResult, ToolDefinition, ToolHandler } from '../agent/types.js'
import type {
  BundledEmit,
  BundledHost,
  BundledNested,
  BundledPaths,
  BundledPlugin,
  BundledPluginResult,
  BundledPresent,
  BundledSessionHost,
  BundledToolCallOptions,
  BundledWake,
} from '../plugin/bundled.js'

/** The host a bundled mechanism gets for its UI half: there isn't one. */
const NO_PLUGIN_HOST: PluginHost = {
  mount() {
    /* a mechanism draws nothing */
  },
  status() {
    /* nor reports a lifecycle to a panel */
  },
  unmount() {
    /* nothing was mounted */
  },
  open() {},
  close() {},
  closeOf() {
    return () => {}
  },
}

export interface BundledRuntimeDeps {
  /** The mechanisms, in load order. */
  plugins: readonly BundledPlugin[]
  /** The kernel tool catalogue a mechanism may add to. */
  registry: ToolRegistry
  /** The bridge that makes a mechanism's module declarations real. */
  moduleBridge: PluginModuleBridge
  /** The live map of plugin-contributed prompt sections. */
  promptSections: Map<string, string>
  /** Which model this session runs — for a mechanism that labels its output. */
  llm: () => PluginLlmInfo | null
  /** The plugin ecosystem, so a mechanism can at least SEE the server list. */
  hub: PluginHub
  /** The program's directories — where a mechanism's session data lives. */
  paths: BundledPaths
  /** The program's conversation surface, for a mechanism that renames it. */
  session: BundledSessionHost
  /** Which surface the program has: terminal or GUI shell. */
  mode: 'cli' | 'desktop'
  /**
   * The program's gallery surface, when it has one.
   *
   * Left absent by a build with no such surface; the mechanism then refuses its
   * tool honestly rather than dropping the request.
   */
  present?: BundledPresent
  /**
   * Dispatch an isolated child run, on the kernel's terms.
   *
   * Supplied by the composition because it owns what isolation MEANS here (a
   * fresh executor, a surface without recursion, no human to ask). A bundled
   * plugin that dispatched work itself would have to reproduce all three, and
   * would get one of them wrong.
   */
  nested: BundledNested
  /**
   * Call a registered tool the way the model does.
   *
   * Absent in a bare runtime (tests that only exercise tools/modules): a
   * mechanism then gets a refusal it can report instead of a silent no-op.
   */
  callTool?: (
    name: string,
    args: Record<string, unknown>,
    opts?: BundledToolCallOptions,
  ) => Promise<CallToolResult>
  /** Background tasks, on a host that has a conversation to wake. */
  tasks?: TaskRegistry
}

export interface BundledRuntime {
  /** What loaded and what did not, for the caller that reports it. */
  results: readonly BundledPluginResult[]
  /** Where a wake-up goes. Installed by the feed once it owns the run slot. */
  setWake(fn: BundledWake | null): void
  /** Where a mechanism's state event goes. Installed by the feed. */
  setEmit(fn: BundledEmit | null): void
  /** Unload every mechanism, in reverse of load order. */
  dispose(): void
}

/** Timers a mechanism made, so unloading takes them with it. */
function trackedTimers(): { timers: PluginTimers; clear(): void } {
  const pending = new Set<() => void>()
  const track = (cancel: () => void): (() => void) => {
    pending.add(cancel)
    return () => {
      pending.delete(cancel)
      cancel()
    }
  }
  return {
    timers: {
      timeout: (fn, ms) => {
        const t = setTimeout(fn, ms)
        if (typeof t.unref === 'function') t.unref()
        return track(() => clearTimeout(t))
      },
      interval: (fn, ms) => {
        const t = setInterval(fn, ms)
        if (typeof t.unref === 'function') t.unref()
        return track(() => clearInterval(t))
      },
    },
    clear() {
      for (const cancel of pending) {
        try {
          cancel()
        } catch {
          /* an already-cleared timer is not a problem */
        }
      }
      pending.clear()
    },
  }
}

/**
 * Load every bundled plugin. Never throws for a plugin's sake: one mechanism
 * that fails to install must cost only itself, exactly as a file plugin does.
 */
export function runBundledPlugins(deps: BundledRuntimeDeps): BundledRuntime {
  // Before the feed exists there is no run slot to put a message into. Saying so
  // is the honest answer — a silently dropped wake-up is indistinguishable from a
  // job that never fired.
  let wake: BundledWake = () => ({
    ok: false,
    reason: 'the host has no run slot yet; wake-up skipped',
  })
  // Nothing is listening during boot, and no mechanism changes user state until
  // a run calls its tools, so a no-op here is honest rather than lossy.
  let publish: BundledEmit = () => undefined
  const cleanups: Array<() => void> = []
  const results: BundledPluginResult[] = []

  for (const plugin of deps.plugins) {
    const timers = trackedTimers()
    const sections = new Set<string>()
    const toolNames = new Set<string>()

    const host: BundledHost = {
      tools: {
        register(def: ToolDefinition, handler: ToolHandler): { ok: boolean; reason?: string } {
          try {
            deps.registry.upsert(def, handler)
            toolNames.add(def.name)
            return { ok: true }
          } catch (err) {
            return { ok: false, reason: err instanceof Error ? err.message : String(err) }
          }
        },
        unregister(name: string): boolean {
          toolNames.delete(name)
          return deps.registry.unregister(name)
        },
        call(
          name: string,
          args: Record<string, unknown>,
          opts?: BundledToolCallOptions,
        ): Promise<CallToolResult> {
          if (!deps.callTool) {
            return Promise.resolve({
              content: [
                {
                  type: 'text',
                  text: `tool calls are not available to bundled plugins in this host (${name})`,
                },
              ],
              isError: true,
            })
          }
          return deps.callTool(name, args, opts)
        },
      },
      wake: (task, opts) => wake(task, opts),
      emit: (event, sessionId) => publish(event, sessionId),
      nested: (input, signal) => deps.nested(input, signal),
      paths: deps.paths,
      session: deps.session,
      mode: deps.mode,
      ...(deps.present ? { present: deps.present } : {}),
      ...(deps.tasks ? { tasks: deps.tasks } : {}),
    }

    const modules: ModuleHandle = deps.moduleBridge.handle(plugin.name)
    const services: Partial<PluginServices> = {
      prompt: {
        section: (id, text) => {
          if (text === null) {
            deps.promptSections.delete(id)
            sections.delete(id)
          } else {
            deps.promptSections.set(id, text)
            sections.add(id)
          }
          return { ok: true }
        },
        sections: () => Object.fromEntries(deps.promptSections),
      },
      timers: timers.timers,
      llm: deps.llm,
    }

    const api: PluginApi = createPluginApi({
      name: plugin.name,
      host: NO_PLUGIN_HOST,
      servers: () => deps.hub.status().map(toServerRow),
      addServer: async () => ({
        ok: false,
        reason: `bundled plugin ${plugin.name} cannot declare tool servers; that is the file-plugin ecosystem's contract`,
      }),
      // Bundled mechanisms add kernel tools through `host.tools` (callable
      // without tool::load). The file-plugin tool handle is a different door and
      // stays closed, so a mechanism cannot quietly become a searchable plugin.
      tools: {
        register: (spec) => ({
          ok: false,
          reason: `bundled plugin ${plugin.name} registers tools through host.tools, not api.tools (${spec.name})`,
        }),
        unregister: (name) => ({ ok: false, reason: `${name} was never registered` }),
        names: () => [],
      },
      modules,
      services,
      capabilities: { tools: false, modules: true, servers: false, ui: false, extras: false },
    })

    try {
      const cleanup = plugin.factory(api, host)
      cleanups.push(() => {
        if (typeof cleanup === 'function') {
          try {
            cleanup()
          } catch {
            /* a mechanism's teardown failing must not strand the others */
          }
        }
        timers.clear()
        for (const id of sections) deps.promptSections.delete(id)
        for (const name of toolNames) deps.registry.unregister(name)
        // Stages and modules a mechanism declared. The bridge owns the record of
        // what it installed, so this is exact rather than best-effort.
        deps.moduleBridge.removeAllFor(plugin.name)
      })
      results.push({ name: plugin.name, state: 'loaded' })
    } catch (err) {
      // Half-installed is worse than absent: take back whatever it managed to
      // add before it threw, then report it.
      timers.clear()
      for (const id of sections) deps.promptSections.delete(id)
      for (const name of toolNames) deps.registry.unregister(name)
      deps.moduleBridge.removeAllFor(plugin.name)
      results.push({
        name: plugin.name,
        state: 'failed',
        reason: err instanceof Error ? err.message : String(err),
      })
    }
  }

  return {
    results: [...results],
    setWake(fn) {
      wake = fn ?? (() => ({ ok: false, reason: 'the host has no run slot; wake-up skipped' }))
    },
    setEmit(fn) {
      publish = fn ?? (() => undefined)
    },
    dispose() {
      for (const cleanup of [...cleanups].reverse()) cleanup()
      cleanups.length = 0
    },
  }
}

/** Re-exported for a plugin file that only needs the tool result shape. */
export type { CallToolResult }
