/**
 * Load the user's UI plugins.
 *
 * A plugin is one file named `<name>.plugin.mjs` in `<configDir>/plugins/` whose
 * default export is called once with the plugin API. That is the whole contract —
 * which is why the examples are single files with no imports at all: everything
 * they need arrives as an argument (see `api.ts`).
 *
 * The `.plugin.mjs` marker is what lets a plugin SHIP OTHER FILES — an MCP server
 * it spawns, a helper module — in the same directory. Treating every `.mjs` as a
 * plugin made a plugin's own server look like a broken plugin; skipping invalid
 * files silently would instead hide a real plugin with a bad export. The
 * filename is a marker both the host and a `ls` can read.
 *
 * Failure is PER PLUGIN. A file that throws on import, exports the wrong thing,
 * or blows up while mounting costs only itself; the boot continues and the
 * failure is reported back so the caller can say what happened. A plugin
 * directory that makes the CLI unstartable would be a worse bug than any plugin.
 */
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createPluginApi } from './api.js'
import type { PluginApi } from './api.js'
import type { PluginHost } from './host.js'
import type { ServerRow } from './model.js'
import type { ServerDraft } from './server-draft.js'
import type { ModuleHandle } from './module-handle.js'

/** What a plugin module may export as its default. */
export type PluginFactory = (api: PluginApi) => void | (() => void) | Promise<void | (() => void)>

export interface LoadPluginsResult {
  /** Names that loaded and mounted. */
  loaded: string[]
  /** Files that did not, each with a reason worth showing. */
  failed: Array<{ file: string; error: string }>
  /** Unmount everything these plugins mounted, and run their own teardown. */
  dispose: () => void
}

export interface LoadPluginsDeps {
  /** The directory to scan. A missing one is simply "no plugins". */
  dir: string
  host: PluginHost
  /** The live server list, for a plugin that wants to draw it. */
  servers: () => ServerRow[]
  /** Declare a server the plugin brought with it. */
  addServer: (
    draft: ServerDraft & { autoLoad?: boolean },
  ) => Promise<{ ok: boolean; reason?: string }>
  /**
   * The module handle for a plugin named `name`.
   *
   * A FUNCTION of the plugin name, not one shared handle: the host tracks what
   * each plugin installed so that unloading one removes exactly its stages. One
   * handle passed to everyone would make "who put this here" unanswerable, and a
   * plugin could then unhook another.
   *
   * Optional so a caller with no module system (an older test harness, a
   * built-in-only session) need not invent one — a plugin calling `api.modules`
   * then gets an empty handle that refuses every insert, which is honest.
   */
  modules?: (name: string) => ModuleHandle
  /**
   * Drop everything a plugin installed into a pipeline.
   *
   * Separate from the plugin's own teardown so it runs even when that teardown
   * threw or was never returned.
   */
  removeStages?: (name: string) => void
}

/**
 * Load every `.mjs` in `dir`. Never throws for a plugin's sake.
 *
 * The api is built per plugin so `api.name` is that plugin's file name — a
 * plugin that logs or labels a surface can name itself without being told.
 */
export async function loadPlugins(deps: LoadPluginsDeps): Promise<LoadPluginsResult> {
  const files = listPluginFiles(deps.dir)
  const loaded: string[] = []
  const failed: Array<{ file: string; error: string }> = []
  const mountedBy = new Map<string, string[]>()
  const teardown: Array<() => void> = []

  for (const file of files) {
    // The plugin's own name: the file, minus the marker.
    const name = file.slice(0, -PLUGIN_SUFFIX.length)
    const api = createPluginApi({
      name,
      host: {
        // Wrap mount/unmount so this loader knows what to take down at exit,
        // without asking the plugin to remember what it mounted.
        ...deps.host,
        mount: (req) => {
          mountedBy.set(name, [...(mountedBy.get(name) ?? []), req.uiId])
          deps.host.mount(req)
        },
      },
      servers: deps.servers,
      addServer: deps.addServer,
      modules: deps.modules?.(name) ?? EMPTY_MODULE_HANDLE,
    })
    try {
      // @vite-ignore — a plugin is a runtime path, never a bundler input.
      const mod = (await import(/* @vite-ignore */ pathToFileURL(join(deps.dir, file)).href)) as {
        default?: PluginFactory
      }
      if (typeof mod.default !== 'function')
        throw new Error('no default export — a plugin exports a function taking the plugin API')
      const cleanup = await mod.default(api)
      if (typeof cleanup === 'function') teardown.push(cleanup)
      loaded.push(name)
    } catch (err) {
      // A half-mounted plugin is worse than an unmounted one: it would leave a
      // pane claiming a slot with nothing behind it.
      for (const uiId of mountedBy.get(name) ?? []) {
        try {
          deps.host.unmount(uiId)
        } catch {
          /* the surface was never registered; nothing to take down */
        }
      }
      mountedBy.delete(name)
      failed.push({ file, error: err instanceof Error ? err.message : String(err) })
    }
  }

  return {
    loaded,
    failed,
    dispose: () => {
      for (const fn of teardown) {
        try {
          fn()
        } catch {
          /* a plugin's teardown failing must not stop the next one's */
        }
      }
      for (const [, uiIds] of mountedBy) for (const uiId of uiIds) deps.host.unmount(uiId)
      mountedBy.clear()
      // Stages are removed by the HOST, not left to each plugin's teardown. A
      // plugin that threw before returning its cleanup would otherwise keep its
      // stage in the pipeline forever, and a stage whose author is gone is worse
      // than no stage — nothing can explain what it is doing there.
      for (const name of loaded) deps.removeStages?.(name)
    },
  }
}

/**
 * The handle a plugin gets when the host has no module system.
 *
 * Refuses everything, and says why. Returning an empty object that looked like it
 * worked would be the silent no-op the handle's own docs warn about.
 *
 * Exported because a caller that has no module system still has to hand the
 * loader SOMETHING, and a second copy of this would be a second definition of
 * what "no module system" means.
 */
export const EMPTY_MODULE_HANDLE: ModuleHandle = {
  modules: () => [],
  isEnabled: () => false,
  insertStage: (_pipeline, spec) => ({
    ok: false,
    reason: `this session has no module system, so stage ${spec.id} was not installed`,
  }),
  removeStage: (_pipeline, id) => ({ ok: false, reason: `${id} was never installed` }),
  stages: () => [],
}

/** The marker that makes a file a plugin rather than a plugin's helper. */
export const PLUGIN_SUFFIX = '.plugin.mjs'

/**
 * Plugin files that are NOT UI plugins, and must not be loaded as one.
 *
 * The core manager lives in the same directory (it ships as an example, and a
 * user copies it to the same place) but takes a different contract: it is handed
 * a registry to fill, not a UI kit and a mount. Loading it here would give it a
 * `PluginApi` with no `register`, and it would fail with "modules.register is not
 * a function" — a message about the wrong thing entirely.
 *
 * A fixed exclusion rather than a manifest: the manager is a fixed point (see
 * `core/manager-loader.ts`) and its filename is already fixed, so a second
 * convention for the same fact would be one more thing to keep in step.
 */
const NOT_UI_PLUGINS = new Set(['core-manager.plugin.mjs'])

/** Plugin files, in a stable order so a UI's slot does not depend on readdir. */
function listPluginFiles(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((f) => f.endsWith(PLUGIN_SUFFIX) && !NOT_UI_PLUGINS.has(f))
      .sort()
  } catch {
    return [] // no plugin directory is the normal first-run state
  }
}
