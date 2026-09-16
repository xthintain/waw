import { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { Box, useInput } from 'ink'
import { appReducer, initialState, lastThinkingIndex } from './ui-state/reducer.js'
import type { AppAction } from './ui-state/reducer.js'
import type { StreamBlock } from './ui-state/model.js'
import { THINK_EXPAND_LINES, THINK_STREAM_LINES } from './ui-state/model.js'
import { kernelFeed } from './feed/feed.js'
import type { Feed } from './feed/feed.js'
import { keyToActions, toKeyEvent } from './input/keys.js'
import { loadLayout, saveLayout } from './store/layout-store.js'
import { captureSessionConfig } from './config/session-config.js'
import { useTerminalSize } from './lib/terminal-size.js'
import { theme } from './theme.js'
import { TopBar } from './shell/TopBar.js'
import { planTopbar } from './shell/topbar-layout.js'
import { styledPinnedRows } from './layout/frame-budget.js'
import { StatusBar } from './shell/StatusBar.js'
import { Stream, fitStream } from './stream/Stream.js'
import type { ThinkCtx } from './stream/Stream.js'
import { EmptyState } from './stream/EmptyState.js'
import { TextInput } from './input/TextInput.js'
import { Palette } from './input/palette.js'
import { HitlPrompt } from './feed/HitlPrompt.js'
import { Panes } from './panes/panes.js'
import { createPluginHost } from './plugin/host.js'
import { mapAgentEvent } from './feed/mapper.js'
import { getUI } from './plugin/registry.js'
import { Overlay } from './plugin/Overlay.js'
import { PluginRegistry } from './plugin/PluginRegistry.js'
import { PLUGIN_REGISTRY_UI } from './plugin/model.js'
import type { PluginUICtx } from './plugin/model.js'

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
    quit()
  }, [state.quitRequested, feed, quit])

  // Auto-restore: on boot, open the most recent session so the transcript on
  // disk is reachable — before this the app always opened a blank welcome panel
  // and a saved conversation could not be reached at all. Runs once, and only
  // when nothing has been drawn yet, so a later render cannot clobber a live
  // turn. The seam is optional (`feed.sessions`), so a bare test feed is fine.
  const bootRef = useRef(false)
  useEffect(() => {
    if (bootRef.current) return
    bootRef.current = true
    if (!feed.session || !feed.sessions) return
    void (async () => {
      const [newest] = await feed.sessions!()
      if (!newest) return
      const saved = await feed.session!(newest.id)
      if (saved) dispatch({ type: 'restore', blocks: saved.blocks, title: saved.title })
    })()
  }, [feed])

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

  useInput((input, key) => {
    const ev = toKeyEvent(input, key)
    const s = stateRef.current
    const actions: AppAction[] = keyToActions(ev, s)
    for (const a of actions) {
      if (a.type === 'submit') {
        const hitl = stateRef.current.hitl
        const answer = stateRef.current.input.trim()
        if (hitl) {
          feed.respond(hitl.id, answer)
          dispatch({ type: 'setInput', value: '' })
        } else {
          const prompt = s.input.trim()
          const running = stateRef.current.agentState === 'run'
          dispatch(a)
          // A message typed mid-turn is queued into the running kernel (drained
          // at its next turn); an idle submit starts a fresh run.
          if (prompt) {
            if (running) feed.queue(prompt)
            else feed.run(prompt)
          }
        }
      } else {
        dispatch(a)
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
    if (state.overlay === PLUGIN_REGISTRY_UI) {
      overlayNode = (
        <Overlay title="plugins" plugin="builtin" lifecycle="active" pids={[]}>
          <PluginRegistry plugins={state.plugins} cursor={state.registryCursor} />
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
  } = fitStream(sourceBlocks, tail, state.scroll, columns, thinkCtx)
  const center =
    state.blocks.length > 0 ? (
      <Stream
        blocks={visibleBlocks}
        clipTop={clipTop}
        clipBottom={clipBottom}
        running={running}
        phase={phase}
        think={thinkCtx}
        columns={columns}
      />
    ) : (
      <EmptyState />
    )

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
          closePlugin={closePlugin}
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
