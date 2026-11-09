/**
 * Load the user's UI plugins.
 *
 * A plugin is one file named `<name>.plugin.mjs` in `<configDir>/plugins/` whose
 * default export is called once with the plugin API. That is the whole contract —
 * which is why the examples are single files with no imports at all: everything
 * they need arrives as an argument (see `api.ts`).
 *
 * A plugin may also be a DIRECTORY carrying `plugin.json`: `{ "entry": "./index.mjs" }`.
 * The directory's name is the plugin's name, and the entry may import helpers
 * beside itself with ordinary relative imports. The package form exists for
 * plugins that outgrow one file; the single-file form stays the default because
 * it is the one that needs no explanation.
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
 *
 * LIFECYCLE is per plugin too, and that is what `control` is for. The first
 * version of this returned one `dispose()` for the whole set, which made a plugin
 * something the session either had or did not: there was no way to try one, no way
 * to turn one off without editing config.json, and no way to pick up an edit to a
 * plugin file without restarting the CLI. A plugin directory a user is meant to
 * EDIT needs the other three verbs.
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createPluginApi } from './api.js'
import type { PluginApi, PluginServices, PluginStoreHandle, PluginTimers } from './api.js'
import type { PluginHost } from './host.js'
import type { ServerRow } from './model.js'
import type { ServerDraft } from './server-draft.js'
import type { ModuleHandle } from './module-handle.js'
import { commandsFromSlashExport } from './slash-export.js'
import { EMPTY_TOOL_HANDLE } from './tool-handle.js'
import type { ToolHandle } from './tool-handle.js'

/** What a plugin module may export as its default. */
export type PluginFactory = (api: PluginApi) => void | (() => void) | Promise<void | (() => void)>

/** One plugin file and what became of it. */
export interface PluginEntry {
  name: string
  /** Entry path RELATIVE to `dir` — `x.plugin.mjs`, or `pkg/index.mjs` for a package. */
  file: string
  /** Absolute directory the file was loaded from. */
  dir: string
  state: 'loaded' | 'disabled' | 'failed'
  /** Why it is `failed`, when it is. */
  reason?: string
}

/**
 * The per-plugin half of the loader — the verbs a one-shot `dispose()` could not
 * express.
 *
 * `enable` / `disable` / `reload` are the three things a user editing a plugin
 * directory needs: try it, stop it, change it. Each reports a refusal rather than
 * throwing, because "already loaded" and "it is off" are answers to read, not
 * errors to lose in a console.
 *
 * None of them touches config.json: remembering a choice is the caller's job (the
 * App owns the file and the user's intent), and a loader that wrote config would
 * be deciding a policy it has no business deciding.
 */
export interface PluginControl {
  /** Every file the loader found, in load order. */
  list(): PluginEntry[]
  /** Import a plugin that is off, or retry one that failed. */
  enable(name: string): Promise<{ ok: boolean; reason?: string }>
  /** Unload a plugin: its UI, its stages, and every server it declared. */
  disable(name: string): Promise<{ ok: boolean; reason?: string }>
  /** Unload and re-read the file, so an edit takes effect without a restart. */
  reload(name: string): Promise<{ ok: boolean; reason?: string }>
  /**
   * Re-read each loaded plugin file and report `slash` exports.
   * Does not re-run the factory.
   */
  scanSlash(): Promise<{
    ok: boolean
    checked: number
    commands: { plugin: string; name: string; description: string }[]
    rejected: { plugin: string; name: string; reason: string }[]
  }>
  /** Unload everything. Synchronous, so a quit path can call it on the way out. */
  dispose(): void
}

export interface LoadPluginsResult {
  /** Names that loaded and mounted. */
  loaded: string[]
  /** Files that did not, each with a reason worth showing. */
  failed: Array<{ file: string; error: string }>
  /** Files left alone because the user switched them off. Not a failure. */
  disabled: string[]
  /** The per-plugin verbs. */
  control: PluginControl
  /** Unmount everything these plugins mounted, and run their own teardown. */
  dispose: () => void
}

export interface LoadPluginsDeps {
  /**
   * The directory to scan. A missing one is simply "no plugins".
   * When `extraDirs` is set, those are scanned too (first occurrence of a name wins).
   */
  dir: string
  /** Additional plugin directories (e.g. desktop bundled demos). Later dirs skip duplicate names. */
  extraDirs?: readonly string[]
  host: PluginHost
  /** Plugin names the user has switched off — not imported at all. */
  disabled?: readonly string[]
  /** The live server list, for a plugin that wants to draw it. */
  servers: () => ServerRow[]
  /**
   * Declare a server the plugin brought with it.
   *
   * `declaredBy` is filled in BY THIS LOADER, never by the plugin: it is the
   * loader that knows which file it is calling, and a plugin naming itself here
   * would be a plugin choosing what the host may remove on its behalf.
   */
  addServer: (
    draft: ServerDraft & { autoLoad?: boolean; declaredBy?: string },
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
   * The tool handle for a plugin named `name`. Per plugin for the same reason
   * `modules` is: the host must be able to take back exactly what one plugin
   * added, and one shared handle could not say whose tool was whose.
   */
  tools?: (name: string) => ToolHandle
  /**
   * Drop everything a plugin installed into a pipeline.
   *
   * Separate from the plugin's own teardown so it runs even when that teardown
   * threw or was never returned.
   */
  removeStages?: (name: string) => void
  /**
   * Take back the servers a plugin declared.
   *
   * Separate from the plugin's teardown for the same reason `removeStages` is:
   * a plugin that threw on its way out must not leave its tool servers running,
   * and the host is the only one that knows which those were.
   */
  removeServers?: (name: string) => void
  /**
   * What this process can actually do. Defaults are inferred from which deps
   * were passed (tools/modules/addServer present → true; ui/extras false unless set).
   */
  capabilities?: Partial<import('./api.js').PluginCapabilities>
  /**
   * The non-UI half of the API, per plugin: prompt sections, the event stream,
   * the model/session facts.
   *
   * A function of the name for the same reason `modules` and `tools` are: what a
   * plugin contributes has to be attributable to it, and unloading must take back
   * exactly its own. The loader supplies `store` and `timers` itself — those need
   * the plugin's directory and its runtime, neither of which the host knows.
   */
  services?: (name: string) => Partial<PluginServices>
}

/**
 * Load every plugin file in `dir`. Never throws for a plugin's sake.
 *
 * The api is built per plugin so `api.name` is that plugin's file name — a
 * plugin that logs or labels a surface can name itself without being told.
 */
export async function loadPlugins(deps: LoadPluginsDeps): Promise<LoadPluginsResult> {
  const located = listPluginFilesAcross([deps.dir, ...(deps.extraDirs ?? [])])
  const off = new Set(deps.disabled ?? [])
  const runtimes = new Map<string, Runtime>()
  /**
   * How many fresh imports this loader has done — the uniqueness in the temp
   * sibling's name. Per loader, so two loaders (a React double-invoke) cannot
   * collide on a filename and hand each other the wrong module.
   */
  let reloads = 0

  const caps = {
    tools: Boolean(deps.tools),
    modules: Boolean(deps.modules),
    servers: true,
    ui: false,
    extras: false,
    ...deps.capabilities,
  }

  for (const { dir, file, name } of located) {
    runtimes.set(name, {
      dir,
      file,
      // Not imported at all when off. Importing and then refusing to run would
      // still execute the file's top level — a plugin is third-party code, and
      // "switched off" has to mean its code does not run.
      state: off.has(name) ? 'disabled' : 'loaded',
      uiIds: [],
      teardown: null,
      timerCancels: new Set(),
      sections: new Set(),
    })
    if (off.has(name)) continue
    await install(name, false)
  }

  /** Import one plugin and let it mount. Records why it failed rather than throwing. */
  async function install(name: string, fresh: boolean): Promise<void> {
    const rt = runtimes.get(name)!
    const hostServices = deps.services?.(name) ?? {}
    // Track which prompt sections this plugin added so unload can take them
    // back. The host keeps the section MAP; the loader only records the ids,
    // because a plugin that forgot to remove its instructions would leave the
    // model following text whose author is gone.
    const prompt = hostServices.prompt
    const api = createPluginApi({
      name,
      capabilities: caps,
      host: {
        // Wrapped so this loader knows what to take down, without asking the
        // plugin to remember what it mounted — and on RELOAD the same wrapper
        // records into the same runtime, so the second mount is also tracked.
        ...deps.host,
        mount: (req) => {
          rt.uiIds.push(req.uiId)
          deps.host.mount(req)
        },
      },
      servers: deps.servers,
      // Stamped with the plugin's own name. A plugin cannot declare a server as
      // belonging to someone else, so unloading it can only ever take back what
      // it actually brought.
      addServer: (draft) => deps.addServer({ ...draft, declaredBy: name }),
      tools: deps.tools?.(name) ?? EMPTY_TOOL_HANDLE,
      modules: deps.modules?.(name) ?? EMPTY_MODULE_HANDLE,
      services: {
        ...hostServices,
        prompt: prompt
          ? {
              section: (id, text) => {
                const res = prompt.section(id, text)
                if (res.ok) {
                  if (text === null) rt.sections.delete(id)
                  else rt.sections.add(id)
                }
                return res
              },
              sections: () => prompt.sections(),
            }
          : undefined,
        // The loader's own two, after the host's: they need the plugin's
        // DIRECTORY and RUNTIME, which only this side knows — and they are what
        // make a plugin's state survive a restart and its timers stop on unload.
        store: storeFor(rt.dir, name),
        timers: timersFor(rt),
      },
    })
    try {
      const mod = await importPlugin(rt.dir, rt.file, fresh)
      if (typeof mod.default !== 'function')
        throw new Error('no default export — a plugin exports a function taking the plugin API')
      const cleanup = await mod.default(api)
      rt.teardown = typeof cleanup === 'function' ? cleanup : null
      rt.state = 'loaded'
      delete rt.reason
    } catch (err) {
      // A half-mounted plugin is worse than an unmounted one: it would leave a
      // pane claiming a slot with nothing behind it.
      dropSurfaces(name)
      rt.state = 'failed'
      rt.reason = err instanceof Error ? err.message : String(err)
    }
  }

  /**
   * Import a plugin file, forcing a FRESH evaluation when `fresh` is set.
   *
   * ESM modules cannot be evicted from the cache, and the cache is keyed on the
   * resolved specifier — a query string does not defeat it (`import('x.mjs?v=1')`
   * hands back the module already loaded from `x.mjs`; that was measured under
   * this project's own test runner, not assumed). So a re-read writes the source
   * to a SIBLING with a name nothing has imported before, and imports that.
   *
   * The sibling goes into the plugin's OWN directory rather than a temp one, and
   * that is not laziness: a plugin may locate its own helpers relative to
   * `import.meta.url` — the `echo-tools` example spawns an MCP server shipped
   * beside it — so a copy in a temp directory would break precisely the plugins
   * that use the documented way to ship files. It is named so `listPluginFiles`
   * cannot mistake it for a plugin, and removed as soon as the import returns
   * (node has read it by then).
   */
  async function importPlugin(
    dir: string,
    file: string,
    fresh: boolean,
  ): Promise<{ default?: PluginFactory; slash?: unknown }> {
    // @vite-ignore — a plugin is a runtime path, never a bundler input.
    if (!fresh)
      return (await import(/* @vite-ignore */ pathToFileURL(join(dir, file)).href)) as {
        default?: PluginFactory
        slash?: unknown
      }
    // A package's entry lives in a subdirectory, and its helpers resolve
    // relative to THAT file, so the fresh copy goes beside the entry rather than
    // beside the plugins root.
    const src = join(dir, file)
    const tmp = join(dirname(src), `${basename(file, '.mjs')}.plugin.reload-${++reloads}.mjs`)
    copyFileSync(src, tmp)
    try {
      return (await import(/* @vite-ignore */ pathToFileURL(tmp).href)) as {
        default?: PluginFactory
        slash?: unknown
      }
    } finally {
      try {
        unlinkSync(tmp)
      } catch {
        /* nothing to clean: the import already ran, and a stray copy is ignored */
      }
    }
  }

  /** Take back everything one plugin claimed: UI, stages, and its tool servers. */
  function dropSurfaces(name: string): void {
    const rt = runtimes.get(name)
    if (!rt) return
    if (rt.teardown) {
      try {
        rt.teardown()
      } catch {
        /* a plugin's teardown failing must not stop the rest of the unload */
      }
      rt.teardown = null
    }
    // Cleared AFTER its own teardown (a plugin may cancel its own timers there),
    // and before the surfaces come down, so nothing it scheduled fires into a
    // half-unloaded plugin.
    for (const cancel of rt.timerCancels) {
      try {
        cancel()
      } catch {
        /* an already-cleared timer is not a problem */
      }
    }
    rt.timerCancels.clear()
    // Withdraw the prompt sections it contributed. Nothing else can: the map is
    // the host's, and an instruction block outliving its plugin is instructions
    // with no author.
    if (rt.sections.size > 0) {
      const prompt = deps.services?.(name)?.prompt
      if (prompt) {
        for (const id of rt.sections) {
          try {
            prompt.section(id, null)
          } catch {
            /* the host is going away too; nothing to clean */
          }
        }
      }
      rt.sections.clear()
    }
    for (const uiId of rt.uiIds) {
      try {
        deps.host.unmount(uiId)
      } catch {
        /* the surface was never registered; nothing to take down */
      }
    }
    rt.uiIds = []
    // Stages and servers are removed by the HOST, not left to each plugin's
    // teardown. A plugin that threw before returning its cleanup would otherwise
    // keep its stage in the pipeline forever, and keep its tool servers
    // answering — both worse than absent, because nothing can explain what they
    // are doing there.
    deps.removeStages?.(name)
    deps.removeServers?.(name)
  }

  function entryOf(name: string): PluginEntry {
    const rt = runtimes.get(name)!
    return {
      name,
      file: rt.file,
      dir: rt.dir,
      state: rt.state,
      ...(rt.reason ? { reason: rt.reason } : {}),
    }
  }

  function settle(name: string, want: 'loaded' | 'disabled'): { ok: boolean; reason?: string } {
    const rt = runtimes.get(name)
    if (!rt) return { ok: false, reason: `no plugin named "${name}"` }
    if (rt.state === want) return { ok: false, reason: `"${name}" is already ${want}` }
    return { ok: true }
  }

  const control: PluginControl = {
    list: () => [...runtimes.keys()].map(entryOf),

    async enable(name) {
      const rt = runtimes.get(name)
      if (!rt) return { ok: false, reason: `no plugin named "${name}"` }
      if (rt.state === 'loaded') return { ok: false, reason: `"${name}" is already loaded` }
      // The file is re-read, not rerun from a cached module: `enable` after an
      // edit is the same errand as `reload`, and two paths that both mean
      // "import this file" would drift.
      rt.state = 'loaded'
      await install(name, true)
      return rt.state === 'loaded'
        ? { ok: true }
        : { ok: false, reason: rt.reason ?? 'failed to load' }
    },

    async disable(name) {
      const refusal = settle(name, 'disabled')
      if (!refusal.ok) return refusal
      dropSurfaces(name)
      runtimes.get(name)!.state = 'disabled'
      return { ok: true }
    },

    async reload(name) {
      const rt = runtimes.get(name)
      if (!rt) return { ok: false, reason: `no plugin named "${name}"` }
      // Off is not a thing to reload: the file is not in force, so "re-read it"
      // has no meaning the user could act on. Saying which key does work is the
      // difference between a refusal and a dead key.
      if (rt.state === 'disabled') return { ok: false, reason: `"${name}" is off — d loads it` }
      dropSurfaces(name)
      rt.state = 'loaded'
      await install(name, true)
      return rt.state === 'loaded'
        ? { ok: true }
        : { ok: false, reason: rt.reason ?? 'failed to load' }
    },

    async scanSlash() {
      const commands: { plugin: string; name: string; description: string }[] = []
      const rejected: { plugin: string; name: string; reason: string }[] = []
      let checked = 0
      for (const [name, rt] of runtimes) {
        if (rt.state !== 'loaded') continue
        checked += 1
        try {
          const mod = await importPlugin(rt.dir, rt.file, true)
          if (mod.slash == null) continue
          const parsed = commandsFromSlashExport(mod.slash)
          for (const item of parsed.rejected) rejected.push({ plugin: name, ...item })
          for (const command of parsed.commands) {
            if (BUILTIN_SLASH.has(command.name)) {
              rejected.push({ plugin: name, name: command.name, reason: '与内置斜杠冲突' })
              continue
            }
            commands.push({ plugin: name, name: command.name, description: command.description })
          }
        } catch (err) {
          rejected.push({
            plugin: name,
            name: '',
            reason: err instanceof Error ? err.message : String(err),
          })
        }
      }
      return { ok: true, checked, commands, rejected }
    },

    dispose() {
      for (const name of runtimes.keys()) {
        const rt = runtimes.get(name)!
        if (rt.state === 'loaded') dropSurfaces(name)
      }
    },
  }

  return {
    loaded: control
      .list()
      .filter((e) => e.state === 'loaded')
      .map((e) => e.name),
    disabled: control
      .list()
      .filter((e) => e.state === 'disabled')
      .map((e) => e.name),
    failed: control
      .list()
      .filter((e) => e.state === 'failed')
      .map((e) => ({ file: e.file, error: e.reason ?? 'failed to load' })),
    control,
    dispose: () => control.dispose(),
  }
}

/** The handle a plugin gets when the host has no module system. */
export const EMPTY_MODULE_HANDLE: ModuleHandle = {
  modules: () => [],
  isEnabled: () => false,
  get: () => undefined,
  insertStage: (_pipeline, spec) => ({
    ok: false,
    reason: `this session has no module system, so stage ${spec.id} was not installed`,
  }),
  removeStage: (_pipeline, id) => ({ ok: false, reason: `${id} was never installed` }),
  declare: (spec) => ({
    ok: false,
    reason: `this session has no module system, so module ${spec.id} was not declared`,
  }),
  stages: () => [],
}

/** Names the desktop composer already owns. A plugin export of the same name is reported, not registered. */
const BUILTIN_SLASH = new Set([
  'new',
  'resume',
  'clear',
  'compact',
  'reasoning',
  'tools',
  'plugins',
  'modules',
  'config',
  'model',
  'help',
  'quit',
  'goal',
  'plan',
  'loop',
  'btw',
  'workflow',
  'subagent',
])

/** The marker that makes a file a plugin rather than a plugin's helper. */
export const PLUGIN_SUFFIX = '.plugin.mjs'

/**
 * A plugin's own name: its file, minus the marker.
 *
 * Exported because a caller that has a file and needs the name the LOADER would
 * give it (to match against `disabledPlugins`, say) must not re-derive the rule
 * — a second copy would be a second definition of what a plugin is called.
 */
export function nameOf(file: string): string {
  return file.endsWith(PLUGIN_SUFFIX) ? file.slice(0, -PLUGIN_SUFFIX.length) : file
}

/** One plugin's live state, private to this loader. */
interface Runtime {
  /** Directory the file was found in (user config or a bundled extra). */
  dir: string
  file: string
  state: 'loaded' | 'disabled' | 'failed'
  /** uiIds this plugin mounted, so unloading takes back exactly its own. */
  uiIds: string[]
  /** What it returned, if anything — run on unload. */
  teardown: (() => void) | null
  /** Cancellers for every timer the plugin made through `api.timers`. */
  timerCancels: Set<() => void>
  /** Prompt section ids the plugin contributed, so unload can withdraw them. */
  sections: Set<string>
  reason?: string
}

/**
 * A plugin's own key/value shelf.
 *
 * The file sits INSIDE the plugin's directory (`.state/<name>.json`) rather than
 * in a central store, so the state travels with the plugin it belongs to and a
 * plugin copied to another machine brings its settings. A directory the process
 * cannot write (a bundled read-only demo) reports a refusal rather than
 * pretending to save.
 */
function storeFor(dir: string, name: string): PluginStoreHandle {
  const stateDir = join(dir, '.state')
  const file = join(stateDir, `${name}.json`)
  const read = (): Record<string, unknown> => {
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
    } catch {
      // Missing or unreadable is "empty", not an error: a first run has no file.
      return {}
    }
  }
  const write = (data: Record<string, unknown>): void => {
    mkdirSync(stateDir, { recursive: true })
    writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  }
  return {
    async get<T>(key: string) {
      return read()[key] as T | undefined
    },
    async set(key, value) {
      try {
        const data = read()
        data[key] = value
        write(data)
        return { ok: true }
      } catch (err) {
        return { ok: false, reason: err instanceof Error ? err.message : String(err) }
      }
    },
    async delete(key) {
      try {
        const data = read()
        delete data[key]
        write(data)
      } catch {
        /* nothing persisted, so nothing to remove */
      }
    },
    async all() {
      return read()
    },
  }
}

/**
 * Timers that die with the plugin.
 *
 * The cancellation is tracked on the plugin's runtime, so unloading takes the
 * timers with it even when the plugin forgot to. `unref` keeps a pending timer
 * from holding the process open — a plugin's schedule must not be able to make
 * the CLI refuse to exit.
 */
function timersFor(rt: Runtime): PluginTimers {
  const track = (cancel: () => void): (() => void) => {
    rt.timerCancels.add(cancel)
    return () => {
      rt.timerCancels.delete(cancel)
      cancel()
    }
  }
  return {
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
  }
}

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
function listPluginFiles(dir: string): Array<{ file: string; name: string }> {
  let names: string[]
  try {
    names = readdirSync(dir).sort()
  } catch {
    return [] // no plugin directory is the normal first-run state
  }
  const out: Array<{ file: string; name: string }> = []
  for (const file of names) {
    if (file.endsWith(PLUGIN_SUFFIX) && !NOT_UI_PLUGINS.has(file))
      out.push({ file, name: nameOf(file) })
  }
  // Packages second, so a plain `<name>.plugin.mjs` wins a name clash with a
  // directory of the same name (a user dropping one file beside a package should
  // not have the package silently shadow it).
  for (const folder of names) {
    if (folder.endsWith(PLUGIN_SUFFIX)) continue
    try {
      if (!statSync(join(dir, folder)).isDirectory()) continue
    } catch {
      continue
    }
    const file = packageEntry(dir, folder)
    if (!file) continue
    if (out.some((p) => p.name === folder)) continue
    out.push({ file, name: folder })
  }
  return out
}

/** The manifest that turns a directory into a plugin package. */
const PLUGIN_MANIFEST = 'plugin.json'

/**
 * Read `<dir>/<folder>/plugin.json` and return its `entry` as a path relative to
 * `dir`, or `null` when the folder is not a usable package.
 *
 * `entry` is resolved and then CONTAINMENT-CHECKED: a manifest is data written by
 * the plugin's author, and `"entry": "../../../something.js"` must not turn a
 * plugin directory into a way to load a file from anywhere. A manifest without an
 * entry, or one pointing at a missing file, is simply not a plugin — the folder is
 * then treated like any other non-plugin directory, with nothing printed at boot.
 */
function packageEntry(dir: string, folder: string): string | null {
  const root = resolve(dir, folder)
  let entry: unknown
  try {
    const raw: unknown = JSON.parse(readFileSync(join(root, PLUGIN_MANIFEST), 'utf8'))
    if (!raw || typeof raw !== 'object') return null
    entry = (raw as { entry?: unknown }).entry
  } catch {
    return null
  }
  if (typeof entry !== 'string' || entry.trim() === '') return null
  const target = resolve(root, entry)
  if (target !== root && !target.startsWith(root + sep)) return null
  if (!existsSync(target)) return null
  return join(folder, entry)
}

/**
 * Scan several directories; the first directory that has a given plugin name wins
 * so a user override in configDir shadows a bundled demo of the same name.
 */
function listPluginFilesAcross(
  dirs: readonly string[],
): Array<{ dir: string; file: string; name: string }> {
  const seen = new Set<string>()
  const out: Array<{ dir: string; file: string; name: string }> = []
  for (const dir of dirs) {
    if (!dir) continue
    for (const { file, name } of listPluginFiles(dir)) {
      if (seen.has(name)) continue
      seen.add(name)
      out.push({ dir, file, name })
    }
  }
  return out
}

/** Absolute path of a plugin's source file from a control list row. */
export function pluginFilePath(entry: PluginEntry): string {
  return join(entry.dir, entry.file)
}
