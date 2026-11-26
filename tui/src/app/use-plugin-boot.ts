import { resetBodyNormalizer, setBodyNormalizer } from '../stream/body-text.js'
import { loadConfig } from '../config/index.js'
import { EMPTY_MODULE_HANDLE } from '../plugin/loader.js'
import { EMPTY_TOOL_HANDLE } from '../plugin/tool-handle.js'
import { useEffect, useRef } from 'react'
import { join } from 'node:path'
import { loadPlugins } from '../plugin/loader.js'
import { resolveConfigDir } from '../config/index.js'
import { bootstrap } from '../core/bootstrap.js'
import { loadCoreManager } from '../core/manager-loader.js'
import { MODULES_UI } from '../plugin/model.js'
// App 的插件装配：boot 用户 UI 插件、持有 loader 控制句柄、同步模块列表。
import type { Dispatch } from 'react'
import type { AppAction, AppState } from '../ui-state/reducer.js'
import type { Feed } from '../feed/feed.js'
import type { PluginControl } from '../plugin/loader.js'
import type { createPluginHost } from '../plugin/host.js'
import { persistDisabledPlugins, toggleFile } from './shell-actions.js'

export function usePluginBoot(deps: {
  feed: Feed
  host: ReturnType<typeof createPluginHost>
  dispatch: Dispatch<AppAction>
  state: AppState
}): void {
  const { feed, host, dispatch, state } = deps
  /**
   * The live per-plugin verbs, once the loader has produced them.
   *
   * A ref rather than state: the loader's control object is an interface, not
   * something the render reads, and re-rendering the whole app when it is
   * replaced would be a render for a value nothing on screen shows.
   */
  const pluginControl = useRef<PluginControl | null>(null)

  // Boot the user's UI plugins: every `.mjs` in `<configDir>/plugins/`.
  //
  // Loaded HERE because this is the one place that has both halves a plugin
  // bridge needs — the plugin host (for mount/status) and the feed (for the
  // server list, and for declaring a server the plugin brings with it).
  //
  // A failure is appended to the transcript rather than swallowed: a plugin that
  // silently does nothing looks exactly like one that was never installed, and
  // the user has no way to tell which. A plugin the user SWITCHED OFF is not a
  // failure and says nothing — it is the state they asked for.
  useEffect(() => {
    let loaded: Awaited<ReturnType<typeof loadPlugins>> | null = null
    let cancelled = false
    void (async () => {
      const dir = join(resolveConfigDir(), 'plugins')

      // The module set, BEFORE the plugins are loaded: the manager fills the
      // registry, and a plugin that inserts a stage asks the registry what is
      // there. Loading them the other way round would have every plugin see an
      // empty program and conclude this build has no pipelines.
      //
      // The outcome is appended rather than assumed. A fallback is not a failure
      // — the program runs either way — but a session quietly missing its manager
      // is one whose module list nobody could explain, and `/modules` would show
      // a set that does not match the file the user edited.
      // The outcome is reported only when it is NOTEWORTHY. A manager that was
      // never installed is the ordinary first-run state — saying so would open
      // every fresh session with a message about a file that was never meant to
      // exist. A manager that is present and broken IS worth saying, because it
      // means the file the user edited is not the file that ran, which they
      // cannot deduce from the program continuing to work.
      const boot = await bootstrap({
        loadManager: () => loadCoreManager(dir),
        registerFallback: (r) => feed.registerBuiltinModules?.(r),
        onDegraded: (reason) =>
          dispatch({
            type: 'append',
            block: { kind: 'meta', err: false, text: `模块降级：${reason}` },
          }),
      })
      feed.adoptModules?.(boot.registry, {
        via: boot.via,
        reason: boot.reason,
        groups: boot.groups,
      })
      // Hand the viewport its markdown gate, NOW that the registry in force exists.
      //
      // This is the half of the switch that a chain stage could not do honestly: the
      // renderer and the row budget both read `bodyText`, and this is what points it
      // at the connector's `normalize` — which asks the registry per call, so flipping
      // the module off makes it the identity on the next frame with no restart and no
      // second opinion about whether markdown is on. Pushed once, because the closure
      // it installs is the thing that is live, not this call.
      const md = feed.connectors?.()?.markdown.normalize
      if (md) setBodyNormalizer(md)

      const res = await loadPlugins({
        dir,
        host,
        // What the user switched off last time. Read from the config the same way
        // the plugin directory is: both are the user's file, and neither should be
        // a second source of truth kept in memory.
        disabled: loadConfig().plugins.disabledPlugins,
        servers: () => feed.pluginServers?.() ?? [],
        addServer: (draft) => feed.addPlugin?.(draft) ?? Promise.resolve({ ok: false }),
        // Per plugin, so the host can tell whose stage is whose — the feed owns
        // the chains, so this is the seam that lets a plugin reach the pipeline
        // the runner actually uses.
        modules: (name) => feed.pluginModules?.(name) ?? EMPTY_MODULE_HANDLE,
        // The non-UI half: prompt sections, the live model, the session, and the
        // event stream. The stream is attached HERE because the feed's
        // `subscribe` is the only way to observe it — a plugin filtering locally
        // would still pay for every frame it does not care about.
        services: (name) => ({
          ...feed.pluginServices?.(name),
          events: {
            on: (type, fn) =>
              feed.subscribe((e) => {
                if (type === '*' || e.type === type) fn(e)
              }),
          },
        }),
        // Per plugin too, and for the same reason: a tool must be removable by
        // the plugin that added it and by nobody else.
        tools: (name) => feed.pluginTools?.(name) ?? EMPTY_TOOL_HANDLE,
        removeStages: (name) => feed.dropPluginStages?.(name),
        // The half of unloading that is invisible when it is missing: a plugin's
        // servers keep answering after its panel is gone.
        removeServers: (name) => {
          feed.dropPluginServers?.(name)
        },
        capabilities: { tools: true, modules: true, servers: true, ui: true, extras: false },
      })
      if (cancelled) {
        res.dispose()
        return
      }
      loaded = res
      // The loader's own list, mirrored into the reducer so the registry can draw
      // the plugins that have no other row: switched off, or broken.
      pluginControl.current = res.control
      // Servers a plugin declared persist with it; a plugin file that was
      // uninstalled is never unloaded, so take its leftover servers back here.
      feed.pruneOrphanPluginServers?.(res.control.list().map((e) => e.name))
      dispatch({ type: 'pluginFiles', files: res.control.list() })
      for (const f of res.failed)
        dispatch({
          type: 'append',
          block: { kind: 'meta', err: true, text: `plugin ${f.file} failed: ${f.error}` },
        })
    })()
    // Reaping on a re-run matters: a plugin may hold timers or a child process,
    // and React runs effects twice in development.
    return () => {
      cancelled = true
      pluginControl.current = null
      loaded?.dispose()
      // The gate is module-level state and this is its owner leaving: a test that
      // mounts two Apps must not inherit the first one's connector.
      resetBodyNormalizer()
    }
  }, [host, feed])

  // Seed the plugin-server list once, synchronously at subscribe time.
  //
  // The subscription alone is not enough: the hub only EMITS on a state change,
  // so a server that is merely declared (idle, which is most of them) would never
  // be announced — opening /plugins on a fresh boot showed an empty registry
  // despite a configured plugin. The feed owns the hub, so it is also the one
  // that can read the list directly.
  useEffect(() => {
    if (feed.pluginServers) dispatch({ type: 'pluginServers', servers: feed.pluginServers() })
  }, [feed])

  // Perform the management key the reducer recorded. The reducer stays pure, so
  // the registry's `d` / `x` / `r` only record WHAT to do; switching a child
  // process off or dropping it is I/O, and the feed is the one holding the hub.
  //
  // The list is re-read afterwards either way. A refusal changed nothing, but a
  // SUCCESS is not announced: the hub drops a removed server from its status map
  // without emitting anything, so without this read the deleted row would stay on
  // screen until the next boot.
  useEffect(() => {
    const op = state.pluginOp
    if (!op) return
    // A declaration and a management key arrive as one intent so this stays one
    // effect with one completion signal; they differ only in which OWNER runs it.
    const perform = async (): Promise<{ ok: boolean; reason?: string }> => {
      if (op.op === 'add')
        return feed.addPlugin ? feed.addPlugin(op.draft) : { ok: false, reason: 'no plugin seam' }
      if (op.target === 'ui') {
        const control = pluginControl.current
        if (!control) return { ok: false, reason: 'the plugin loader is not ready' }
        if (op.op === 'remove')
          return { ok: false, reason: `"${op.name}" is a file in your plugin directory` }
        const res =
          op.op === 'reload' ? await control.reload(op.name) : await toggleFile(control, op.name)
        // The choice is only worth persisting when it CHANGED something: writing
        // the file after a refused op would record a state the user never reached.
        if (res.ok) {
          const saved = persistDisabledPlugins(control)
          // A toggle that survives the session but not a restart is the kind of
          // half-truth this whole feature exists to remove, so a failed write is
          // said out loud rather than left to the next boot to reveal.
          if (!saved.ok)
            dispatch({
              type: 'append',
              block: {
                kind: 'meta',
                err: true,
                text: `plugin 开关未写入 config：${saved.reason}`,
              },
            })
        }
        return res
      }
      return feed.managePlugin
        ? feed.managePlugin(op.op, op.id)
        : { ok: false, reason: 'no plugin seam' }
    }
    let live = true
    void (async () => {
      const res = await perform()
      if (!live) return
      dispatch({ type: 'pluginOpDone', notice: res.ok ? null : (res.reason ?? 'failed') })
      if (feed.pluginServers) dispatch({ type: 'pluginServers', servers: feed.pluginServers() })
      // The file list changes on EVERY UI-plugin verb (a load adds a UI row and
      // drops a file row; a disable does the reverse), and the cursor is clamped
      // against it, so a stale list would leave the cursor on the wrong row.
      if (pluginControl.current)
        dispatch({ type: 'pluginFiles', files: pluginControl.current.list() })
    })()
    return () => {
      live = false
    }
  }, [feed, state.pluginOp])

  // A module toggle: the reducer recorded the intent, this performs it against
  // the live registry, and the result is reported either way. A refusal is a
  // NORMAL outcome — the required rule and the dependency rule both live in the
  // registry and it is the only thing that can answer — so the reason is what
  // the panel shows rather than an error being thrown.
  useEffect(() => {
    const op = state.modulesOp
    if (!op) return
    // The CURRENT state is read from the feed rather than carried in the action:
    // the action says WHICH module, not which direction, so a double-press
    // cannot send two toggles computed from the same stale value.
    const current = feed.modulesView?.().modules.find((m) => m.id === op.id)?.enabled ?? false
    const res = feed.setModuleEnabled?.(op.id, !current) ?? {
      ok: false,
      reason: 'no module system',
    }
    dispatch({ type: 'modulesOpDone', notice: res.ok ? null : (res.reason ?? 'refused') })
    // The order is re-read because a toggle can change what the view shows —
    // and because the cursor indexes it, a stale list would point at the wrong
    // module on the next key.
    if (feed.modulesView) {
      dispatch({ type: 'setModuleOrder', order: feed.modulesView().modules.map((m) => m.id) })
    }
    // Deps are the intent and the feed, and nothing else: `modulesView()` is read
    // at effect time, so listing the panel state would re-run this on a cursor
    // move and toggle the module twice.
  }, [feed, state.modulesOp])

  // The module order is mirrored into the reducer whenever the overlay opens, so
  // the key router can answer "what is under the cursor" without calling the
  // feed. Refreshed on open rather than continuously: the set cannot change
  // while the panel is closed except by a plugin load, which re-runs this.
  useEffect(() => {
    if (state.overlay !== MODULES_UI) return
    const view = feed.modulesView?.()
    if (view) dispatch({ type: 'setModuleOrder', order: view.modules.map((m) => m.id) })
    // Open only: the set cannot change while the panel is closed except by a
    // plugin load, which re-runs the toggle effect above and refreshes it there.
  }, [feed, state.overlay])
}
