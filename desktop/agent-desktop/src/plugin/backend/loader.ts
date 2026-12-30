/**
 * Load the user's UI plugins.
 *
 * Ported from `tui/src/plugin/loader.ts` (the TUI backend), with ONE seam
 * changed for the browser: where the TUI reads a directory with `node:fs` and
 * imports a file URL, this loader is handed a `PluginSource` — list names,
 * import a module. The bundled source (`sources.ts`) serves `src/plugins/
 * *.plugin.mjs` through Vite's `import.meta.glob`; a future shell can supply a
 * disk or URL source without touching anything below.
 *
 * Everything else is the TUI's: per-plugin failure isolation, per-plugin
 * lifecycle (`enable` / `disable` / `reload` / `dispose`), and the rule that a
 * switched-off plugin is never imported at all.
 *
 * The factory contract is unchanged: a plugin is ONE `.plugin.mjs` file whose
 * default export is called once with the plugin API and may return a dispose
 * function.
 */
import { logPlugin } from '../plugin-log-store'
import { getPlugins } from '../registry'
import { forgetSlashModule, noteSlashModule, registerSlashExport } from '../slash-scan'
import { createPluginApi, type PluginApi, type PluginSettingsHandle } from './api'
import type { PluginHost } from './host'
import type { ServerRow } from './model'
import type { ServerDraft } from './server-draft'
import type { ModuleHandle } from './module-handle'
import { EMPTY_TOOL_HANDLE } from './tool-handle'
import type { ToolHandle } from './tool-handle'
import type { PluginCssControl, PluginUiControl } from './ui-controls'

/** Where plugin modules come from. The loader never touches the disk itself. */
export interface PluginSource {
  /** Every plugin name the source offers, in load order. */
  list(): string[]
  /**
   * Import one plugin module by name.
   *
   * `fresh` asks for a re-read (enable/reload after an edit). A source that
   * cannot re-read may ignore it and hand back its cached module — the FACTORY
   * is re-run either way, which is what takes effect.
   */
  import(name: string, fresh: boolean): Promise<{ default?: PluginFactory; slash?: unknown }>
}

/** What a plugin module may export as its default. */
export type PluginFactory = (api: PluginApi) => void | (() => void) | Promise<void | (() => void)>

/** One plugin file and what became of it. */
export interface PluginEntry {
  name: string
  state: 'loaded' | 'disabled' | 'failed'
  /** Why it is `failed`, when it is. */
  reason?: string
}

/**
 * The per-plugin half of the loader — the verbs a one-shot `dispose()` could not
 * express. `enable` / `disable` / `reload` are the three things a user editing a
 * plugin needs: try it, stop it, change it. Each reports a refusal rather than
 * throwing.
 */
export interface PluginControl {
  /** Every plugin the loader knows, in load order. */
  list(): PluginEntry[]
  /** Import a plugin that is off, or retry one that failed. */
  enable(name: string): Promise<{ ok: boolean; reason?: string }>
  /** Unload a plugin: its UI and every contribution it made. */
  disable(name: string): Promise<{ ok: boolean; reason?: string }>
  /** Unload and re-run the factory, so an edit takes effect without a restart. */
  reload(name: string): Promise<{ ok: boolean; reason?: string }>
  /** Unload everything. Synchronous, so a quit path can call it on the way out. */
  dispose(): void
}

export interface LoadPluginsResult {
  /** Names that loaded and mounted. */
  loaded: string[]
  /** Plugins that did not, each with a reason worth showing. */
  failed: Array<{ name: string; error: string }>
  /** Plugins left alone because the user switched them off. Not a failure. */
  disabled: string[]
  /** The per-plugin verbs. */
  control: PluginControl
  /** Unmount everything these plugins mounted, and run their own teardown. */
  dispose: () => void
}

export interface LoadPluginsDeps {
  /** Where the modules come from. */
  source: PluginSource
  host: PluginHost
  /** Plugin names the user has switched off — not imported at all. */
  disabled?: readonly string[]
  /** The live server list, for a plugin that wants to draw it. */
  servers: () => ServerRow[]
  /**
   * Declare a server the plugin brought with it. `declaredBy` is filled in BY
   * THIS LOADER, never by the plugin.
   */
  addServer: (
    draft: ServerDraft & { autoLoad?: boolean; declaredBy?: string },
  ) => Promise<{ ok: boolean; reason?: string }>
  /**
   * Extra API surface this host adds on top of the TUI contract — the desktop's
   * contribution points (backgrounds / commands / settings). A FUNCTION of the
   * plugin name, so every contribution can be attributed (and taken back) per
   * plugin.
   */
  extras?: (name: string) => object
  /** The module handle for a plugin named `name`. */
  modules?: (name: string) => ModuleHandle
  /** The tool handle for a plugin named `name`. */
  tools?: (name: string) => ToolHandle
  /** Browser-only: per-plugin UI override handle. */
  ui?: (name: string) => PluginUiControl
  /** Browser-only: per-plugin stylesheet handle. */
  css?: (name: string) => PluginCssControl
  /** Browser-only: per-plugin persisted settings handle. */
  settings?: (name: string) => PluginSettingsHandle
  /** Take back every UI override a plugin registered. */
  removeUi?: (name: string) => void
  /** Take back every stylesheet a plugin registered. */
  removeCss?: (name: string) => void
  /** Drop settings subscriptions a plugin left behind. */
  removeSettings?: (name: string) => void
  /**
   * Drop everything a plugin installed into a pipeline. Separate from the
   * plugin's own teardown so it runs even when that teardown threw.
   */
  removeStages?: (name: string) => void
  /**
   * Take back the servers a plugin declared. Separate from the plugin's
   * teardown for the same reason.
   */
  removeServers?: (name: string) => void
  /**
   * Take back the contributions a plugin made through `extras` (desktop
   * extension point; the TUI loader has no such half).
   */
  removeExtras?: (name: string) => void
  /** Override capability flags passed into each factory. */
  capabilities?: Partial<import('./api').PluginCapabilities>
}

/** Load every plugin the source offers. Never throws for a plugin's sake. */
export async function loadPlugins(deps: LoadPluginsDeps): Promise<LoadPluginsResult> {
  const rawNames = deps.source.list()
  const filteredOut = rawNames.filter((name) => NOT_UI_PLUGINS.has(`${name}${PLUGIN_SUFFIX}`))
  const names = rawNames.filter((name) => !NOT_UI_PLUGINS.has(`${name}${PLUGIN_SUFFIX}`))
  logPlugin({
    level: 'debug',
    stage: 'discover',
    message: `发现 ${rawNames.length} 个候选插件（可加载 UI 插件 ${names.length} 个）`,
    detail: JSON.stringify({ rawNames, names, filteredOut }),
  })
  const off = new Set(deps.disabled ?? [])
  const runtimes = new Map<string, Runtime>()
  const caps = {
    tools: false,
    modules: false,
    servers: false,
    ui: true,
    extras: Boolean(deps.extras),
    ...deps.capabilities,
  }

  for (const name of names) {
    runtimes.set(name, {
      // Not imported at all when off. Importing and then refusing to run would
      // still execute the file's top level — a plugin is third-party code, and
      // "switched off" has to mean its code does not run.
      state: off.has(name) ? 'disabled' : 'loaded',
      uiIds: [],
      teardown: null,
      inflight: null,
    })
    if (off.has(name)) {
      logPlugin({
        level: 'info',
        stage: 'discover',
        plugin: name,
        message: '跳过已禁用插件',
      })
      continue
    }
    await install(name, false)
  }

  /** Import one plugin and let it mount. Records why it failed rather than throwing. */
  async function install(name: string, fresh: boolean): Promise<void> {
    const rt = runtimes.get(name)!
    // The factory is third-party async work (dynamic import, fetch). Serialising
    // installs per plugin means disable/reload never race a half-finished one:
    // they wait for it, then tear down whatever it managed to mount.
    const run = (async () => {
      const tStart = Date.now()
      let failStage: 'import' | 'eval' | 'mount' = 'import'
      const extras = deps.extras?.(name) ?? {}
      const api = {
        ...createPluginApi({
          name,
          capabilities: caps,
          host: {
            // Wrapped so this loader knows what to take down, without asking the
            // plugin to remember what it mounted.
            ...deps.host,
            mount: (req: Parameters<PluginHost['mount']>[0]) => {
              const prevStage = failStage
              failStage = 'mount'
              // A reopen is a mount of the same uiId: keep the teardown list a
              // set, or repeated opens grow it without bound.
              if (!rt.uiIds.includes(req.uiId)) rt.uiIds.push(req.uiId)
              deps.host.mount(req)
              logPlugin({
                level: 'debug',
                stage: 'mount',
                plugin: name,
                message: `挂载 UI surface: ${req.uiId}`,
                detail: JSON.stringify({ uiId: req.uiId, slot: req.slot, title: req.title }),
              })
              failStage = prevStage
            },
            unmount: (uiId: string) => {
              rt.uiIds = rt.uiIds.filter((id) => id !== uiId)
              deps.host.unmount(uiId)
              logPlugin({
                level: 'debug',
                stage: 'mount',
                plugin: name,
                message: `卸载 UI surface: ${uiId}`,
                detail: JSON.stringify({ uiId }),
              })
            },
          },
          servers: deps.servers,
          // Stamped with the plugin's own name. A plugin cannot declare a server
          // as belonging to someone else.
          addServer: (draft: ServerDraft & { autoLoad?: boolean }) =>
            deps.addServer({ ...draft, declaredBy: name }),
          tools: deps.tools?.(name) ?? EMPTY_TOOL_HANDLE,
          modules: deps.modules?.(name) ?? EMPTY_MODULE_HANDLE,
          ...(deps.ui ? { uiControl: deps.ui(name) } : {}),
          ...(deps.css ? { css: deps.css(name) } : {}),
          ...(deps.settings ? { settings: deps.settings(name) } : {}),
        }),
        ...extras,
      } satisfies PluginApi & object
      try {
        const tImport = Date.now()
        const mod = await deps.source.import(name, fresh)
        logPlugin({
          level: 'debug',
          stage: 'import',
          plugin: name,
          message: `导入模块完成 (fresh=${fresh})`,
          durationMs: Date.now() - tImport,
        })
        failStage = 'eval'
        if (typeof mod.default !== 'function')
          throw new Error('no default export — a plugin exports a function taking the plugin API')
        const tEval = Date.now()
        const cleanup = await mod.default(api)
        logPlugin({
          level: 'debug',
          stage: 'eval',
          plugin: name,
          message: '插件 factory 执行完成',
          durationMs: Date.now() - tEval,
        })
        noteSlashModule(name, mod.slash)
        rt.teardown = typeof cleanup === 'function' ? cleanup : null
        rt.state = 'loaded'
        delete rt.reason
        if (mod.slash != null) {
          const rejected = registerSlashExport(name, mod.slash)
          const acceptedCount = getPlugins().find((p) => p.id === name)?.slash?.length ?? 0
          logPlugin({
            level: rejected.length > 0 ? 'warn' : 'debug',
            stage: 'eval',
            plugin: name,
            message: `slash 导出已处理：接受 ${acceptedCount} 个，拒绝 ${rejected.length} 个`,
            ...(rejected.length > 0 ? { detail: JSON.stringify(rejected) } : {}),
          })
        }
        logPlugin({
          level: 'info',
          stage: 'mount',
          plugin: name,
          message: 'UI 插件加载完成',
          durationMs: Date.now() - tStart,
        })
      } catch (err) {
        // A half-mounted plugin is worse than an unmounted one: it would leave a
        // pane claiming a slot with nothing behind it.
        const errMsg = err instanceof Error ? err.message : String(err)
        logPlugin({
          level: 'error',
          stage: failStage,
          plugin: name,
          message: errMsg,
          detail: err instanceof Error ? err.stack : undefined,
          durationMs: Date.now() - tStart,
        })
        forgetSlashModule(name)
        dropSurfaces(name)
        rt.state = 'failed'
        rt.reason = errMsg
      }
    })()
    rt.inflight = run
    try {
      await run
    } finally {
      if (rt.inflight === run) rt.inflight = null
    }
  }

  /** Let an in-flight install finish so an unload sees everything it mounted. */
  async function settlePending(rt: Runtime): Promise<void> {
    try {
      await rt.inflight
    } catch {
      /* install() records its own failures; nothing to rethrow here */
    }
  }

  /** Take back everything one plugin claimed: UI, stages, servers, contributions. */
  function dropSurfaces(name: string): void {
    const rt = runtimes.get(name)
    if (!rt) return
    const unmountedCount = rt.uiIds.length
    if (rt.teardown) {
      try {
        rt.teardown()
      } catch (err) {
        /* a plugin's teardown failing must not stop the rest of the unload */
        logPlugin({
          level: 'warn',
          stage: 'unload',
          plugin: name,
          message: `插件 teardown 抛出异常: ${err instanceof Error ? err.message : String(err)}`,
          detail: err instanceof Error ? err.stack : undefined,
        })
      }
      rt.teardown = null
    }
    for (const uiId of rt.uiIds) {
      try {
        deps.host.unmount(uiId)
      } catch {
        /* the surface was never registered; nothing to take down */
      }
    }
    rt.uiIds = []
    // Stages, servers and contributions are removed by the HOST, not left to
    // each plugin's teardown: a plugin that threw on its way out must not keep
    // its stage in the pipeline or its tools answering.
    deps.removeStages?.(name)
    deps.removeServers?.(name)
    deps.removeExtras?.(name)
    deps.removeUi?.(name)
    deps.removeCss?.(name)
    deps.removeSettings?.(name)
    forgetSlashModule(name)
    logPlugin({
      level: 'debug',
      stage: 'unload',
      plugin: name,
      message: `插件资源已回收（卸载 ${unmountedCount} 个 UI surface）`,
    })
  }

  function entryOf(name: string): PluginEntry {
    const rt = runtimes.get(name)!
    return {
      name,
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
      if (!rt) {
        const reason = `no plugin named "${name}"`
        logPlugin({
          level: 'warn',
          stage: 'control',
          plugin: name,
          message: `enable 被拒绝: ${reason}`,
        })
        return { ok: false, reason }
      }
      if (rt.state === 'loaded') {
        const reason = `"${name}" is already loaded`
        logPlugin({
          level: 'warn',
          stage: 'control',
          plugin: name,
          message: `enable 被拒绝: ${reason}`,
        })
        return { ok: false, reason }
      }
      await settlePending(rt)
      rt.state = 'loaded'
      await install(name, true)
      if (rt.state === 'loaded') {
        logPlugin({ level: 'info', stage: 'control', plugin: name, message: 'enable 完成' })
        return { ok: true }
      }
      const reason = rt.reason ?? 'failed to load'
      logPlugin({
        level: 'error',
        stage: 'control',
        plugin: name,
        message: `enable 失败: ${reason}`,
      })
      return { ok: false, reason }
    },

    async disable(name) {
      const rt = runtimes.get(name)
      const refusal = settle(name, 'disabled')
      if (!refusal.ok) {
        logPlugin({
          level: 'warn',
          stage: 'control',
          plugin: name,
          message: `disable 被拒绝: ${refusal.reason}`,
        })
        return refusal
      }
      await settlePending(rt!)
      dropSurfaces(name)
      rt!.state = 'disabled'
      logPlugin({ level: 'info', stage: 'control', plugin: name, message: 'disable 完成' })
      return { ok: true }
    },

    async reload(name) {
      const rt = runtimes.get(name)
      if (!rt) {
        const reason = `no plugin named "${name}"`
        logPlugin({
          level: 'warn',
          stage: 'control',
          plugin: name,
          message: `reload 被拒绝: ${reason}`,
        })
        return { ok: false, reason }
      }
      // Off is not a thing to reload: the file is not in force, so "re-read it"
      // has no meaning the user could act on. Saying which key does work is the
      // difference between a refusal and a dead key.
      if (rt.state === 'disabled') {
        const reason = `"${name}" is off — enable loads it`
        logPlugin({
          level: 'warn',
          stage: 'control',
          plugin: name,
          message: `reload 被拒绝: ${reason}`,
        })
        return { ok: false, reason }
      }
      await settlePending(rt)
      dropSurfaces(name)
      rt.state = 'loaded'
      await install(name, true)
      if (rt.state === 'loaded') {
        logPlugin({ level: 'info', stage: 'control', plugin: name, message: 'reload 完成' })
        return { ok: true }
      }
      const reason = rt.reason ?? 'failed to load'
      logPlugin({
        level: 'error',
        stage: 'control',
        plugin: name,
        message: `reload 失败: ${reason}`,
      })
      return { ok: false, reason }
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
      .map((e) => ({ name: e.name, error: e.reason ?? 'failed to load' })),
    control,
    dispose: () => control.dispose(),
  }
}

/** The handle a plugin gets when the host has no module system. */
export const EMPTY_MODULE_HANDLE: ModuleHandle = {
  modules: () => [],
  isEnabled: () => false,
  insertStage: (_pipeline, spec) => ({
    ok: false,
    reason: `stage ${spec.id} runs on tui-host (api.capabilities.modules), not in the browser`,
  }),
  removeStage: (_pipeline, id) => ({ ok: false, reason: `${id} was never installed here` }),
  stages: () => [],
}

/** The marker that makes a file a plugin rather than a plugin's helper. */
export const PLUGIN_SUFFIX = '.plugin.mjs'

/**
 * A plugin's own name: its file, minus the marker.
 *
 * Exported because a caller that has a file and needs the name the LOADER would
 * give it (to match against `disabled`, say) must not re-derive the rule.
 */
export function nameOf(file: string): string {
  return file.endsWith(PLUGIN_SUFFIX) ? file.slice(0, -PLUGIN_SUFFIX.length) : file
}

/** One plugin's live state, private to this loader. */
interface Runtime {
  state: 'loaded' | 'disabled' | 'failed'
  /** uiIds this plugin mounted, so unloading takes back exactly its own. */
  uiIds: string[]
  /** What it returned, if anything — run on unload. */
  teardown: (() => void) | null
  /** The import/factory call currently running, if any. */
  inflight: Promise<void> | null
  reason?: string
}

/**
 * Plugin files that are NOT UI plugins, and must not be loaded as one.
 *
 * Kept from the TUI loader: its `core-manager.plugin.mjs` takes a different
 * contract (a registry to fill, not a UI kit), and loading it here would fail
 * with a message about the wrong thing entirely.
 */
const NOT_UI_PLUGINS = new Set(['core-manager.plugin.mjs'])
