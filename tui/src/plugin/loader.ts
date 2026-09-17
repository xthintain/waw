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
    },
  }
}

/** The marker that makes a file a plugin rather than a plugin's helper. */
export const PLUGIN_SUFFIX = '.plugin.mjs'

/** Plugin files, in a stable order so a UI's slot does not depend on readdir. */
function listPluginFiles(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((f) => f.endsWith(PLUGIN_SUFFIX))
      .sort()
  } catch {
    return [] // no plugin directory is the normal first-run state
  }
}
