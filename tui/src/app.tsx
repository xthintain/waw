import { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { join } from 'node:path'
import { Box, Text, useInput } from 'ink'
import { appReducer, initialState, lastThinkingIndex } from './ui-state/reducer.js'
import type { AppAction } from './ui-state/reducer.js'
import type { StreamBlock } from './ui-state/model.js'
import { THINK_EXPAND_LINES, THINK_STREAM_LINES } from './ui-state/model.js'
import { kernelFeed } from './feed/feed.js'
import type { Feed } from './feed/feed.js'
import { resolveShellTarget } from './agent/shell-target.js'
import { chunkToKeyEvents, keyToActions } from './input/keys.js'
import { loadLayout, saveLayout } from './store/layout-store.js'
import { captureSessionConfig } from './config/session-config.js'
import { useTerminalSize } from './lib/terminal-size.js'
import { theme } from './theme.js'
import { TopBar } from './shell/TopBar.js'
import { planTopbar } from './shell/topbar-layout.js'
import { styledPinnedRows } from './layout/frame-budget.js'
import { planPanes } from './layout/plan-panes.js'
import { StatusBar } from './shell/StatusBar.js'
import { Stream, fitStream } from './stream/Stream.js'
import type { ThinkCtx } from './stream/Stream.js'
import { setBodyNormalizer, resetBodyNormalizer } from './stream/body-text.js'
import { EmptyState } from './stream/EmptyState.js'
import { TextInput } from './input/TextInput.js'
import { Palette } from './input/palette.js'
import { HitlPrompt } from './feed/HitlPrompt.js'
import { Panes } from './panes/panes.js'
import { ToolsShelf } from './panes/ToolsShelf.js'
import { createPluginHost } from './plugin/host.js'
import { mapAgentEvent } from './feed/mapper.js'
import { getUI } from './plugin/registry.js'
import { Overlay } from './plugin/Overlay.js'
import { PluginRegistry } from './plugin/PluginRegistry.js'
import { formatPluginHelp } from './plugin/help.js'
import {
  CONFIG_UI,
  MODEL_UI,
  MODULES_UI,
  PLUGIN_HELP_UI,
  PLUGIN_REGISTRY_UI,
  TOOLS_UI,
} from './plugin/model.js'
import { ConfigPanel } from './config/ConfigPanel.js'
import { ModelPanel } from './config/ModelPanel.js'
import { ModulesPanel, groupModules, looseModules } from './config/ModulesPanel.js'
import { openModelPanel } from './config/model-panel.js'
import { activeProvider } from './config/provider-choices.js'
import { readProviders } from './config/provider-choices.js'
import { openPanel } from './config/panel-state.js'
import { loadConfig, readLlmFileBlock, saveConfig } from './config/index.js'
import { STREAM_LEADING } from './stream/leading.js'
import type { PluginUICtx } from './plugin/model.js'
import { loadPlugins, EMPTY_MODULE_HANDLE } from './plugin/loader.js'
import type { PluginControl } from './plugin/loader.js'
import { EMPTY_TOOL_HANDLE } from './plugin/tool-handle.js'
import { bootstrap } from './core/bootstrap.js'
import { loadCoreManager } from './core/manager-loader.js'
import { compactNote } from './agent/context.js'
import { resolveConfigDir } from './config/index.js'

/**
 * The provider catalogue, as the FILE holds it. Reading it can fail (no file yet, an
 * unreadable one), and a panel that cannot open because of that would be worse than a
 * panel showing the one provider the session is already using — which is what an empty
 * block resolves to.
 */
function readLlmFileBlockSafe(): Parameters<typeof openPanel>[0] {
  try {
    return readLlmFileBlock(resolveConfigDir())
  } catch {
    return {}
  }
}

/** Write the catalogue the panel produced, merged into whatever else the file holds. */
function saveConfigPatch(
  patch: Record<string, unknown>,
): { ok: true } | { ok: false; reason: string } {
  try {
    return saveConfig(resolveConfigDir(), patch)
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * Flip one plugin FILE, resolving the direction from its live state.
 *
 * The direction is read from the loader rather than carried in the intent, for
 * the same reason the hub's toggle resolves its own: two `d` presses on one row
 * must not both be computed from the value on screen when the first one landed.
 */
async function toggleFile(
  control: PluginControl,
  name: string,
): Promise<{ ok: boolean; reason?: string }> {
  const entry = control.list().find((e) => e.name === name)
  if (!entry) return { ok: false, reason: `no plugin named "${name}"` }
  return entry.state === 'loaded' ? control.disable(name) : control.enable(name)
}

/**
 * Remember which plugin files are off, so the switch survives a restart.
 *
 * Merged into the `plugins` block rather than written whole, so the user's
 * `autoLoad` / `servers` / `storePath` — and anything hand-added beside them —
 * come through the write untouched. A switch that quietly dropped the rest of the
 * file would be a worse bug than the one it fixes.
 */
function persistDisabledPlugins(
  control: PluginControl,
): { ok: true } | { ok: false; reason: string } {
  const off = control
    .list()
    .filter((e) => e.state === 'disabled')
    .map((e) => e.name)
  return saveConfigPatch({ plugins: { disabledPlugins: off } })
}

/**
 * Leave the process. Ink registers its own exit hook (signal-exit), so the
 * terminal is handed back — including the native caret cli.tsx hides at boot and
 * Ink's per-frame cursor management re-shows on teardown.
 */
function defaultQuit(): void {
  process.exit(0)
}

/**
 * The TUI root — the wiring hub. Owns the reducer (dispatch!), the feed
 * subscription, the global keyboard router, and the render composition. The
 * agent's token/tool content comes from the feed (backend's job); everything
 * here is frontend interactivity. The plugin host is created against the same
 * dispatch, so a plugin's mount/status/open become regular reducer actions.
 */
export function App({ feed: feedProp, onQuit }: { feed?: Feed; onQuit?: () => void }) {
  // The feed is built FIRST so the reducer can be seeded from it synchronously:
  // the header must show the configured model / reasoning / ctx from the very
  // first frame, and a UI default must never be pushed back as if the user chose
  // it (see the reasoning-sync effect below).
  const feed = useMemo(() => feedProp ?? kernelFeed(), [feedProp])
  const [state, dispatch] = useReducer(appReducer, undefined, () => {
    const base = initialState()
    const seeded = feed.metrics?.()
    return seeded ? { ...base, metrics: { ...base.metrics, ...seeded } } : base
  })
  const stateRef = useRef(state)
  stateRef.current = state

  // Agent-turn frame ticker: drives the rolling gradient on the `agent` label
  // (and the live `working` bottom marker) while a turn is running. Killed the
  // moment the turn closes, so an idle/done frame costs zero CPU.
  const running = state.agentState === 'run'
  const [phase, setPhase] = useState(0)
  useEffect(() => {
    if (!running) return
    const id = setInterval(() => setPhase((p) => p + 1), 90)
    return () => clearInterval(id)
  }, [running])

  // ── Thinking window: one-shot collapse/expand transitions ──
  // The shimmer and breathing ride the `phase` ticker (free while running); the
  // two transitions each need a few frames of their own, so they get a single
  // short timer that exists only while a transition is in flight.
  const lastThink = lastThinkingIndex(state.blocks)
  const lastThinkBlock = lastThink >= 0 ? state.blocks[lastThink] : undefined
  const settledMs = lastThinkBlock?.kind === 'thinking' ? lastThinkBlock.ms : undefined
  const [anim, setAnim] = useState<{
    index: number
    kind: 'collapse' | 'expand'
    t: number
  } | null>(null)
  const prevStamp = useRef<{ index: number; ms: number | undefined }>({ index: -1, ms: undefined })
  const prevFocus = useRef<{ index: number; focus: boolean }>({ index: -1, focus: false })

  // A segment settling (its span lands on the block) plays the collapse.
  useEffect(() => {
    const prev = prevStamp.current
    if (
      lastThink >= 0 &&
      settledMs !== undefined &&
      prev.index === lastThink &&
      prev.ms === undefined
    )
      setAnim({ index: lastThink, kind: 'collapse', t: 0 })
    prevStamp.current = { index: lastThink, ms: settledMs }
  }, [lastThink, settledMs])

  // ctrl+e opening a segment plays the reveal.
  useEffect(() => {
    const idx = state.thinkView?.index ?? -1
    const focus = state.thinkView?.focus === true
    const prev = prevFocus.current
    if (focus && (!prev.focus || prev.index !== idx)) setAnim({ index: idx, kind: 'expand', t: 0 })
    prevFocus.current = { index: idx, focus }
  }, [state.thinkView?.index, state.thinkView?.focus])

  useEffect(() => {
    if (!anim) return
    const dur = anim.kind === 'collapse' ? 400 : 320
    const t0 = Date.now()
    const id = setInterval(() => {
      const t = Math.min(1, (Date.now() - t0) / dur)
      if (t >= 1) setAnim(null)
      else setAnim((a) => (a ? { ...a, t } : a))
    }, 80)
    return () => clearInterval(id)
  }, [anim?.index, anim?.kind])

  // The animated body-line count handed to the renderer AND the row budget, so
  // the frame never reserves rows the picture isn't drawing.
  const thinkAnim = useMemo(() => {
    if (!anim) return null
    const b = state.blocks[anim.index]
    if (!b || b.kind !== 'thinking') return null
    const cap =
      state.thinkView?.focus && state.thinkView.index === anim.index
        ? THINK_EXPAND_LINES
        : THINK_STREAM_LINES
    const lines = Math.ceil(cap * (anim.kind === 'collapse' ? 1 - anim.t : anim.t))
    return { index: anim.index, lines: Math.max(0, lines), kind: anim.kind }
  }, [anim, state.blocks, state.thinkView])

  const thinkCtx: ThinkCtx = {
    running,
    focusIndex: state.thinkView?.focus ? state.thinkView.index : null,
    offset: state.thinkView?.offset ?? 0,
    follow: state.thinkView?.follow ?? running,
    streamCap: THINK_STREAM_LINES,
    expandCap: THINK_EXPAND_LINES,
    anim: thinkAnim,
  }

  // Feed: the stream's event source. Submit drives it; a real kernel may emit
  // plugin-mount / metrics events as it runs. `feedProp` is a test seam — a feed
  // whose subscribe emits a hitl event up front. It is built above (before the
  // reducer) so the header can be seeded from config.

  // Layout persistence: hydrate once, then save on reorder/dock changes. The
  // hydrate effect MUST run before the feed subscription effect — it sets the
  // stored dock first so a plugin panel UI (mounted by boot `pluginMount`) appends
  // on top rather than being clobbered by the stored pane list.
  useEffect(() => {
    const loaded = loadLayout()
    if (loaded)
      dispatch({ type: 'hydrateLayout', chipOrder: loaded.chipOrder, panes: loaded.panes })
  }, [])
  useEffect(() => {
    saveLayout({ chipOrder: state.chipOrder, panes: state.layout.panes })
  }, [state.chipOrder, state.layout.panes])

  // Plugin host: a stable seam against the reducer. Mounting is driven by the
  // kernel — `subscribe` emits `pluginMount` events, which `mapAgentEvent` routes
  // to `host.mount`.
  const host = useMemo(() => createPluginHost(dispatch), [dispatch])
  useEffect(() => feed.subscribe((e) => mapAgentEvent(e, dispatch, host)), [feed, host])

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

  // Reasoning effort: the reducer owns the displayed level (chip + header), and
  // every change is pushed to the kernel so the NEXT request uses it (the feed
  // persists it and reports whether it survives a restart). The first
  // observation is the boot seed coming FROM the feed, so it is never pushed
  // back — that would let a UI default overwrite the configured level.
  const syncedReasoning = useRef<string | null>(null)
  useEffect(() => {
    const effort = state.metrics.reasoning
    if (syncedReasoning.current === null || syncedReasoning.current === effort) {
      syncedReasoning.current = effort
      return
    }
    syncedReasoning.current = effort
    feed.setReasoning?.(effort)
  }, [feed, state.metrics.reasoning])

  // Bind the SESSION configuration. The App owns it (model, effort, chip order,
  // panes) and the feed owns the session file, so the App hands over a provider
  // that the feed calls at save time. Reading through `stateRef` keeps the
  // registration stable (no re-register per keystroke) while still capturing the
  // configuration actually in force.
  useEffect(() => {
    feed.setSessionConfig?.(() =>
      captureSessionConfig({
        model: stateRef.current.metrics.model,
        reasoningEffort: stateRef.current.metrics.reasoning,
        contextTokens: stateRef.current.metrics.ctxCap,
        chipOrder: stateRef.current.chipOrder,
        panes: stateRef.current.layout.panes,
      }),
    )
  }, [feed])

  // The /tools inventory: read straight from the feed, so the pane describes the
  // session rather than a fixture. The memo is keyed on the plugin list because a
  // server changing state republishes THAT, and the inventory includes it — and
  // on the module order, because a module switch also changes which built-ins are
  // offered. Omitting the second key was a real bug: `/modules` said `shell off`
  // while this pane went on listing `shell::exec`, 7 of 7, until a restart.
  const toolInventory = useMemo(
    () => feed.toolInventory?.() ?? [],
    [feed, state.pluginServers, state.moduleOrder],
  )

  const closePlugin = (uiId: string) => dispatch({ type: 'pluginClose', uiId })

  // Quit: the ONE place the process actually leaves. ctrl+c, `/quit` and the
  // File ▸ Quit item all reduce to `state.quitRequested`; the reducer only
  // records the intent (it must stay pure), and this effect owns the teardown:
  // cancel the running kernel so tools / the LLM stream are aborted, then leave.
  // `onQuit` is the test seam — the harness passes a spy instead of exiting.
  const quit = onQuit ?? defaultQuit
  useEffect(() => {
    if (!state.quitRequested) return
    feed.cancel()
    // Reap the plugin child processes BEFORE leaving. `dispose` may be async (the
    // MCP SDK ends a server's stdin and then signals it), and `process.exit`
    // would cut that short — orphaning every stdio plugin the session loaded,
    // still holding its pipes. A feed without `dispose` (a test double, an older
    // caller) quits immediately, as before.
    const done = feed.dispose?.()
    if (done && typeof (done as Promise<void>).then === 'function') {
      let left = false
      const leave = () => {
        if (left) return
        left = true
        quit()
      }
      // Bounded: a wedged server must not trap the user in a CLI they asked to
      // quit. The same 2s the SDK allows itself per signal, plus a margin.
      const timer = setTimeout(leave, 5000)
      void Promise.resolve(done).then(
        () => {
          clearTimeout(timer)
          leave()
        },
        () => {
          clearTimeout(timer)
          leave()
        },
      )
    } else {
      quit()
    }
  }, [state.quitRequested, feed, quit])

  // Boot starts a NEW conversation — deliberately no auto-restore. Opening a
  // saved transcript is a deliberate act (`/resume`), never a boot side effect:
  // otherwise the CLI greets you with yesterday's turn, and a stale conversation
  // reads as the current one. `feed.sessions`/`feed.session` exist only for the
  // `/resume` effect below.

  // `/resume` — the reducer records only the request (it must stay pure); the
  // I/O lives here. `/resume` lists what can be opened, `/resume <id>` opens it.
  useEffect(() => {
    const req = state.resumeRequested
    if (!req || !feed.sessions || !feed.session) return
    // Clear first: the request must fire exactly once, not on every re-render.
    dispatch({ type: 'resumeHandled' })
    void (async () => {
      const list = await feed.sessions!()
      if (typeof req === 'string') {
        const saved = await feed.session!(req)
        if (saved) {
          dispatch({ type: 'restore', blocks: saved.blocks, title: saved.title })
          return
        }
        dispatch({
          type: 'append',
          block: { kind: 'meta', text: `no session "${req}" — /resume lists them` },
        })
        return
      }
      // Bare `/resume`: show the list, most recent first.
      if (list.length === 0) {
        dispatch({ type: 'append', block: { kind: 'meta', text: 'no saved sessions' } })
        return
      }
      // ONE block, newline-joined. Consecutive `text` blocks coalesce (right for
      // streaming deltas), so dispatching one block per session would run every
      // entry together on a single line.
      const rows = list
        .slice(0, 10)
        .map((s) => `${s.id}  ${s.title}`)
        .join('\n')
      dispatch({ type: 'append', block: { kind: 'meta', text: 'recent sessions' } })
      dispatch({ type: 'append', block: { kind: 'text', text: rows } })
      dispatch({
        type: 'append',
        block: { kind: 'meta', text: 'resume one with  /resume <id>' },
      })
    })()
  }, [state.resumeRequested, feed])

  // /new: the reducer resets the transcript; forgetting the CONVERSATION is the
  // feed's job, because the feed owns the message array the model sees.
  useEffect(() => {
    if (!state.newSessionRequested) return
    feed.newSession?.()
    dispatch({ type: 'newSessionHandled' })
  }, [feed, state.newSessionRequested])

  // /model: the picker opens from the ACTIVE PROVIDER (a model belongs to one provider),
  // read from the file — and the provider's /models endpoint is asked in the BACKGROUND,
  // so the command draws immediately instead of waiting on a round trip.
  useEffect(() => {
    if (state.overlay !== MODEL_UI || state.model) return
    const provider = activeProvider(readProviders(readLlmFileBlockSafe()))
    if (!provider) {
      dispatch({
        type: 'append',
        block: { kind: 'meta', err: true, text: '没有可用的 provider —— 先用 /config 添加一个' },
      })
      dispatch({ type: 'configDone', close: true })
      return
    }
    dispatch({ type: 'modelOpen', panel: openModelPanel(provider) })
    void (async () => {
      const res = (await feed.providerModels?.()) ?? {
        ok: false,
        models: [],
        reason: 'no endpoint',
      }
      dispatch({ type: 'modelFetched', result: res })
    })()
  }, [feed, state.overlay, state.model])

  // Perform the pick: a model belongs to the provider in force, so it is written into
  // that provider's entry — and, like a provider switch, it lands on the NEXT run.
  useEffect(() => {
    const effect = state.modelEffect
    if (!effect) return
    if (effect.kind === 'close') {
      dispatch({ type: 'modelDone' })
      dispatch({ type: 'configDone', close: true })
      return
    }
    const panel = state.model
    if (panel) {
      const file = readLlmFileBlockSafe()
      const list = readProviders(file)
      const providers = list.providers.map((p) =>
        p.id === panel.provider.id ? { ...p, model: effect.model } : p,
      )
      const res = saveConfigPatch({ llm: { active: list.active, providers } })
      dispatch({
        type: 'append',
        block: {
          kind: 'meta',
          err: !res.ok,
          text: res.ok
            ? `已把 ${panel.provider.id} 的模型设为 ${effect.model}（下一轮生效）`
            : `写入失败：${res.reason}`,
        },
      })
    }
    dispatch({ type: 'modelDone' })
  }, [feed, state.modelEffect, state.model])

  // /config: the reducer opened the overlay; the CATALOGUE and the session's own
  // settings are I/O and live-状态, so the App reads them and hands the panel in. One
  // frame of "no panel" is the cost of keeping the reducer pure.
  useEffect(() => {
    if (state.overlay !== CONFIG_UI || state.config) return
    const file = readLlmFileBlockSafe()
    // The SETTINGS come from the feed (it owns the runtime the kernel reads); only the
    // provider catalogue is read from the file. A panel built from literals shows
    // defaults the session may not be using.
    const live = feed.panelSettings?.()
    dispatch({
      type: 'configOpen',
      panel: openPanel(file, {
        // Same per-platform fallback the feed uses (`panelSettings`): the literal
        // 'pwsh' that used to sit here told a Linux session it was running pwsh.
        shell: live?.shell ?? resolveShellTarget().name,
        shellFromEnv: !!process.env.WAW_SHELL_EXECUTABLE?.trim(),
        apiKeyFromEnv: !!process.env.WAW_LLM_API_KEY?.trim(),
        leading: live?.leading ?? String(STREAM_LEADING),
        autoCompact: live?.autoCompact ?? 'on',
        threshold: live?.threshold ?? '85%',
      }),
    })
  }, [feed, state.overlay, state.config])

  // Perform the panel's pending effect. Switching a provider or changing a setting is
  // the feed's business (it owns the kernel), writing the file is the config module's —
  // and the panel is told what happened so it can say so.
  useEffect(() => {
    const effect = state.configEffect
    if (!effect) return
    if (effect.kind === 'close') {
      dispatch({ type: 'configDone', close: true })
      return
    }
    if (effect.kind === 'setting') {
      const value = effect.id === 'leading' ? (Number(effect.value) as 1 | 1.5 | 2) : effect.value
      const patch =
        effect.id === 'shell'
          ? { shell: effect.value }
          : effect.id === 'leading'
            ? { leading: value as 1 | 1.5 | 2 }
            : effect.id === 'autoCompact'
              ? { autoCompact: effect.value === 'on' }
              : effect.id === 'threshold'
                ? { compactThreshold: Number(effect.value.replace('%', '')) / 100 }
                : {}
      if (Object.keys(patch).length > 0) feed.reconfigure?.(patch)
      dispatch({ type: 'configDone' })
      return
    }
    if (effect.kind === 'apply') {
      const res = feed.reconfigure?.({ provider: effect.active })
      dispatch({
        type: 'append',
        block: {
          kind: 'meta',
          err: !!res?.saveError,
          text: res?.saveError
            ? `provider 切换失败：${res.saveError}`
            : `已切换 provider 为 ${effect.active}（下一轮生效）`,
        },
      })
      dispatch({ type: 'configDone' })
      return
    }
    if (effect.kind === 'save') {
      // The draft, written as the catalogue the file holds — merged, so a key this code
      // does not know about survives.
      const draft = state.config?.draft
      const res = draft
        ? saveConfigPatch({ llm: { active: draft.active, providers: draft.providers } })
        : { ok: false as const, reason: 'no panel' }
      dispatch({
        type: 'append',
        block: {
          kind: 'meta',
          err: !res.ok,
          text: res.ok
            ? '已写入 config.json · provider 下一轮生效，设置立即生效'
            : `写入失败：${res.reason}`,
        },
      })
      dispatch({ type: 'configDone' })
    }
  }, [feed, state.configEffect, state.config])

  // /compact: compact now, and report it either way. Compaction deletes information,
  // so silence would be the one thing worse than the deletion itself.
  useEffect(() => {
    if (!state.compactRequested) return
    dispatch({ type: 'compactHandled' })
    void (async () => {
      const outcome = await feed.compactOutcome?.()
      const report = outcome?.report ?? feed.compact?.()
      dispatch({
        type: 'append',
        block: {
          kind: 'meta',
          metaKind: 'compaction',
          text:
            outcome?.note ??
            (report
              ? compactNote(report, stateRef.current.metrics.ctxCap)
              : '无需压缩：上下文未超过阈值，或已无可压缩的工具结果'),
        },
      })
    })()
  }, [feed, state.compactRequested])

  useInput((input, key) => {
    // The /config panel owns the keyboard while it is open: its keys must not fall
    // through into the prompt (a panel "x" is a command, not a letter).
    if (state.overlay === CONFIG_UI || state.overlay === MODEL_UI) {
      for (const ev of chunkToKeyEvents(input, key)) {
        // The two overlays speak the same key shape, so the MESSAGE differs and nothing
        // else does — which is why they can be learned from each other.
        dispatch({
          type: state.overlay === CONFIG_UI ? 'configKey' : 'modelKey',
          key: {
            input: ev.input,
            upArrow: ev.upArrow,
            downArrow: ev.downArrow,
            return: ev.return,
            escape: ev.escape,
          },
        })
      }
      return
    }
    // `shadow` mirrors the reducer as this callback's actions are dispatched.
    // One read can carry SEVERAL keys (see `chunkToKeyEvents`: a coalesced
    // `"hello\r"` is text-then-Enter), and React batches the dispatches — so
    // `stateRef.current` still holds the state from before this callback while
    // the second key is routed. A submit that read it would carry an empty
    // prompt, `feed.run` would never be called, and the optimistic
    // `agentState: 'run'` the reducer sets would sit on screen forever with no
    // turn behind it. Advancing a local copy through the same reducer makes each
    // key in the chunk see the ones before it, exactly as the reducer does.
    let shadow = stateRef.current
    const step = (a: AppAction): void => {
      dispatch(a)
      shadow = appReducer(shadow, a)
    }
    for (const ev of chunkToKeyEvents(input, key)) {
      for (const a of keyToActions(ev, shadow)) {
        if (a.type !== 'submit') {
          step(a)
          continue
        }
        const hitl = shadow.hitl
        if (hitl) {
          feed.respond(hitl.id, shadow.input.trim())
          step({ type: 'setInput', value: '' })
          continue
        }
        const prompt = shadow.input.trim()
        const running = shadow.agentState === 'run'
        step(a)
        // A message typed mid-turn is queued into the running kernel (drained
        // at its next turn); an idle submit starts a fresh run.
        if (prompt) {
          if (running) feed.queue(prompt)
          else feed.run(prompt)
        }
      }
    }
  })

  // Plugin render context: the reported lifecycle/PIDs live in reducer state,
  // and `close` asks the host to drop the UI back out of its slot.
  const ctxFor = (uiId: string): PluginUICtx => {
    const meta = state.plugins[uiId]
    return {
      lifecycle: meta?.lifecycle ?? 'active',
      pids: meta?.pids ?? [],
      close: () => closePlugin(uiId),
    }
  }

  // Overlay: a fullscreen surface replaces the whole frame (Ink can't layer).
  let overlayNode = null
  if (state.overlay) {
    if (state.overlay === CONFIG_UI && state.config) {
      overlayNode = (
        <Overlay title="config" plugin="builtin" lifecycle="active" pids={[]}>
          <ConfigPanel state={state.config} />
        </Overlay>
      )
    } else if (state.overlay === MODEL_UI && state.model) {
      overlayNode = (
        <Overlay title="model" plugin="builtin" lifecycle="active" pids={[]}>
          <ModelPanel state={state.model} />
        </Overlay>
      )
    } else if (state.overlay === PLUGIN_REGISTRY_UI) {
      overlayNode = (
        <Overlay
          title="plugins"
          plugin="builtin"
          lifecycle="active"
          pids={[]}
          hints={[
            { keys: 'enter', label: 'open' },
            { keys: 'd', label: 'on/off' },
            { keys: 'x', label: 'remove' },
            { keys: 'r', label: 'reload' },
            { keys: 'a', label: 'add' },
            { keys: 'h', label: 'help' },
          ]}
        >
          <PluginRegistry
            plugins={state.plugins}
            servers={state.pluginServers}
            files={state.pluginFiles}
            cursor={state.registryCursor}
            notice={state.pluginNotice}
            add={state.registryAdd}
          />
        </Overlay>
      )
    } else if (state.overlay === MODULES_UI) {
      // Read LIVE from the feed rather than carried in state: the module set can
      // change while this is open (a plugin loads, a switch flips), and a copy
      // would show a program that is not the one running.
      const view = feed.modulesView?.()
      overlayNode = (
        <Overlay
          title="modules"
          plugin="builtin"
          lifecycle="active"
          pids={[]}
          hints={[{ keys: 'esc', label: 'close' }]}
        >
          {view ? (
            <ModulesPanel
              view={{
                via: view.via,
                reason: view.reason,
                groups: groupModules(view.modules, view.groups),
                loose: looseModules(view.modules, view.groups),
                // The cursor and the last refusal, so the row the user is on is
                // visible and a refused toggle says why. Both come from state
                // rather than the view: they are the session's, not the set's.
                cursorId: state.moduleOrder[state.modulesCursor],
                notice: state.modulesNotice,
              }}
            />
          ) : (
            <Text color={theme.dim}>{'this session has no module system'}</Text>
          )}
        </Overlay>
      )
    } else if (state.overlay === PLUGIN_HELP_UI) {
      // The SAME text `plugin::help` returns, so the model and the author read
      // one contract. Read live, like /modules: the servers listed are the ones
      // declared now, not when the overlay was written.
      const text = formatPluginHelp({
        configDir: resolveConfigDir(),
        servers: state.pluginServers.map((s) => ({
          id: s.id,
          state: s.state,
          toolCount: s.toolCount,
        })),
      })
      overlayNode = (
        <Overlay title="plugin help" plugin="builtin" lifecycle="active" pids={[]} navigate={false}>
          <Box flexDirection="column">
            {text.split('\n').map((line, i) => (
              // A blank line is written as a single space: Ink drops an empty
              // Text, which would silently collapse the paragraph breaks.
              <Text key={i} color={theme.dim}>
                {line || ' '}
              </Text>
            ))}
          </Box>
        </Overlay>
      )
    } else {
      const meta = state.plugins[state.overlay]
      const render = getUI(state.overlay)
      if (meta && render) {
        overlayNode = (
          <Overlay
            title={meta.title}
            plugin={meta.plugin}
            lifecycle={meta.lifecycle}
            pids={meta.pids}
          >
            {render(ctxFor(state.overlay))}
          </Overlay>
        )
      }
    }
  }

  const palette = state.palette
  // Size is taken PASSIVELY (lib/terminal-size): one read at mount, then
  // push-only updates on the terminal's `resize` event — no polling.
  const { columns, rows } = useTerminalSize()
  // ── Width budget for the center column ──
  // `columns` is the WHOLE terminal, which is right for the chrome (header,
  // status bar, input, palette — they span the frame) and WRONG for the center
  // column, which shares its row with any docked pane. Handing the center's
  // content the terminal width is what let the transcript's right-aligned rows
  // and the welcome card paint over a docked pane. `planPanes` divides the row
  // and is the single source for both halves.
  const plan = useMemo(() => planPanes(columns ?? 80, state.layout), [columns, state.layout])
  // ── Height budget for the stream ──
  // The header's height comes from the SAME plan TopBar draws from
  // (`shell/topbar-layout`): as the terminal narrows it drops clusters from the
  // right, and a row that has nothing left disappears — so the reserved rows
  // shrink with it instead of leaving dead space. The only other thing that adds
  // rows is an OPEN MENU, whose items drop into the line under the menu row.
  // The plan already includes an open submenu (and hides the status row while
  // the menu bar is focused), so this IS the header height.
  const topbarRows = planTopbar(columns, state).rows
  // Chrome = header + StatusBar + TextInput, plus the palette when open, plus an
  // open approval gate, plus the body frame's 2 border rows. The frame REPLACED
  // the old two 1-row gutters: its top/bottom rules ARE the air separating the
  // body from the chrome. The gate MUST be counted here — leaving it out pushed
  // the gate and the input row past the bottom of the frame, so the prompt's key
  // hints were never painted at all.
  const reserved = styledPinnedRows({
    headerRows: topbarRows,
    palette: palette !== null,
    hitl: state.hitl,
  })
  // The stream is bounded to that budget so a huge block never overflows into the
  // pinned input row. Bounding is by rendered row count — wrap-aware (a CJK/long
  // line folds into several visual rows) via `columns` — anchoring the newest
  // content at the bottom. `scroll` browses upward.
  const tail = rows ? Math.max(rows - reserved, 2) : Number.MAX_SAFE_INTEGER
  // Mirror the size into the reducer so  can report it (diagnostics) and
  // the page step for PgUp/PgDn is one viewport — only the App knows how tall
  // the body band ended up.
  const viewRows = rows ? tail : 10
  useEffect(() => {
    dispatch({ type: 'setTermSize', columns, rows, viewRows })
  }, [columns, rows, viewRows])
  // While a turn is open (running, no close yet) the frame keeps a live `working`
  // bottom edge — synthetic, appended to the blocks so `fitStream` budgets for it.
  const lastKind = state.blocks[state.blocks.length - 1]?.kind
  const live: StreamBlock | null =
    running && lastKind !== 'close' ? { kind: 'close', label: 'working', live: true } : null
  const sourceBlocks = live ? [...state.blocks, live] : state.blocks
  const {
    blocks: visibleBlocks,
    clipTop,
    clipBottom,
    firstIndex,
    maxScroll,
  } = fitStream(sourceBlocks, tail, state.scroll, plan.centerColumns, thinkCtx)
  // The renderer is the only thing that knows how many rows the content occupies,
  // and the reducer is what OWNS the offset — so the measurement is handed over.
  // Without this the stored offset grows past the oldest row and a step back down is
  // spent undoing that instead of moving.
  useEffect(() => {
    dispatch({ type: 'setScrollLimit', max: maxScroll })
  }, [maxScroll])
  const center =
    state.blocks.length > 0 ? (
      <Stream
        blocks={visibleBlocks}
        clipTop={clipTop}
        clipBottom={clipBottom}
        firstIndex={firstIndex}
        running={running}
        phase={phase}
        think={thinkCtx}
        columns={plan.centerColumns}
      />
    ) : (
      <EmptyState columns={plan.centerColumns} />
    )

  // The `/tools` inventory, built HERE rather than with the other overlays above:
  // its rows are clipped to the terminal width, and the whole terminal is what an
  // overlay gets — it replaces the frame, so unlike the center it is not a slice
  // of it. (It is not in the chain above because it needs that width, which is
  // only known past this point.)
  if (state.overlay === TOOLS_UI) {
    overlayNode = (
      <Overlay
        title="tools"
        plugin="builtin"
        lifecycle="active"
        pids={[]}
        // Read-only list: no cursor, so no arrow hint — the footer must not
        // advertise a key with nothing behind it.
        navigate={false}
      >
        <ToolsShelf items={toolInventory} width={columns ? columns - 2 : undefined} />
      </Overlay>
    )
  }

  if (overlayNode) return overlayNode

  return (
    <Box flexDirection="column" height={rows}>
      <Box flexShrink={0}>
        <TopBar state={state} closePlugin={closePlugin} columns={columns} />
      </Box>
      {/* The body frame's border rows are the structural air (they replaced the
          old gutter rows). Under height pressure Yoga compresses flexible
          children — fractional heights make Ink paint every OTHER row — which
          is how the bottom gap once vanished while the top one survived. The
          band gets an EXPLICIT height and `flexShrink={0}` so the frame, and
          the pinned chrome below it, survive any pressure. */}
      <Box
        flexShrink={0}
        height={rows ? tail + 2 : undefined}
        flexDirection="column"
        borderStyle="round"
        borderColor={theme.line2}
      >
        <Panes
          layout={state.layout}
          center={center}
          plugins={state.plugins}
          tools={toolInventory}
          closePlugin={closePlugin}
          widths={plan.paneColumns}
        />
      </Box>
      <Box flexShrink={0}>
        <StatusBar
          agentState={state.agentState}
          layoutMode={state.layoutMode}
          grabbing={state.layoutGrabbing}
          palette={palette ? palette.kind : null}
          thinkFocus={state.thinkView?.focus === true}
          hasThinking={lastThink >= 0}
          columns={columns}
          scrollRows={state.scroll}
        />
      </Box>
      {palette ? (
        <Box flexShrink={0}>
          <Palette kind={palette.kind} input={state.input} cursor={palette.cursor} />
        </Box>
      ) : null}
      {state.hitl ? (
        <Box flexShrink={0}>
          <HitlPrompt hitl={state.hitl} />
        </Box>
      ) : null}
      {/* The input is the LAST rendered line so the terminal cursor (and thus the
          Windows IME anchor, when typing) sits at the prompt rather than at the
          frame's bottom-right corner. */}
      <Box flexShrink={0}>
        <TextInput
          value={state.input}
          cursor={state.cursor}
          palette={palette ? (palette.kind === '/' ? '/ commands' : '@ files') : null}
          columns={columns}
        />
      </Box>
    </Box>
  )
}
