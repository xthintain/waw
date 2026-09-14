import { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { Box, useInput } from 'ink'
import type { Key } from 'ink'
import { appReducer, initialState } from './ui-state/reducer.js'
import type { AppAction } from './ui-state/reducer.js'
import type { StreamBlock } from './ui-state/model.js'
import { kernelFeed } from './feed/feed.js'
import type { Feed } from './feed/feed.js'
import { keyToActions } from './input/keys.js'
import type { KeyEvent } from './input/keys.js'
import { loadLayout, saveLayout } from './store/layout-store.js'
import { TopBar } from './shell/TopBar.js'
import { StatusBar } from './shell/StatusBar.js'
import { Stream, fitStream } from './stream/Stream.js'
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
 * Read the terminal's VISIBLE height. `stdout.getWindowSize()` returns the
 * window, while `stdout.rows` can report the console scrollback-buffer height
 * (huge on Windows), which would make the stream unbounded and let it spill into
 * the pinned input row. Prefer the window, fall back to `.rows`; if neither is a
 * positive number (test harness / piped stdout) leave it unbounded so tests
 * still see every block.
 */
export function readTerminalRows(
  stdout: {
    getWindowSize?: () => [number, number]
    rows?: number
  } = process.stdout,
): number | undefined {
  const g = stdout?.getWindowSize?.()
  const rows = Array.isArray(g) ? g[1] : stdout?.rows
  return typeof rows === 'number' && Number.isFinite(rows) && rows > 0 ? rows : undefined
}

/** Terminal height that re-renders on `resize` so the stream re-bounds live. */
function useTerminalRows(): number | undefined {
  const [rows, setRows] = useState<number | undefined>(() => readTerminalRows())
  useEffect(() => {
    const onResize = () => setRows(readTerminalRows())
    process.stdout?.on?.('resize', onResize)
    return () => {
      process.stdout?.off?.('resize', onResize)
    }
  }, [])
  return rows
}

/** Convert Ink's Key + typed input into our normalized KeyEvent. */
function toKeyEvent(input: string, key: Key): KeyEvent {
  // For ctrl combos Ink delivers the letter name via `input` (e.g. ctrl+c → 'c');
  // surface that as `text` and keep `input` as printable text only.
  return {
    input: key.ctrl ? '' : input,
    text: key.ctrl ? input : '',
    return: key.return,
    escape: key.escape,
    backspace: key.backspace,
    tab: key.tab,
    delete: key.delete,
    leftArrow: key.leftArrow,
    rightArrow: key.rightArrow,
    upArrow: key.upArrow,
    downArrow: key.downArrow,
    ctrl: key.ctrl,
    shift: key.shift,
    meta: key.meta,
  }
}

/**
 * The TUI root — the wiring hub. Owns the reducer (dispatch!), the feed
 * subscription, the global keyboard router, and the render composition. The
 * agent's token/tool content comes from the feed (backend's job); everything
 * here is frontend interactivity. The plugin host is created against the same
 * dispatch, so a plugin's mount/status/open become regular reducer actions.
 */
export function App({ feed: feedProp }: { feed?: Feed }) {
  const [state, dispatch] = useReducer(appReducer, undefined, () => initialState())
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

  // Feed: the stream's event source. Submit drives it; a real kernel may emit
  // plugin-mount / metrics events as it runs. `feedProp` is a test seam — a feed
  // whose subscribe emits a hitl event up front.
  const feed = useMemo(() => feedProp ?? kernelFeed(), [feedProp])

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

  const closePlugin = (uiId: string) => dispatch({ type: 'pluginClose', uiId })

  useInput((input, key) => {
    const ev = toKeyEvent(input, key)
    if (ev.ctrl && (ev.text === 'c' || ev.text === 'C')) {
      feed.cancel()
      process.exit(0)
    }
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
  // Fill the terminal so the input row stays pinned to the bottom regardless of
  // stream growth or an open dropdown. Reads the VISIBLE window height (not the
  // scrollback buffer) and re-bounds on resize. Under the test harness no size
  // is reported, so the height is left unbounded there (tests are unaffected).
  const rows = useTerminalRows()
  // Bound the stream to the rows that fit above the footer so a huge block
  // never overflows into the pinned input row. Bounding is by rendered line
  // count (a single multi-line text block can be taller than the viewport),
  // anchoring the newest content at the bottom. `scroll` browses upward.
  const reserved = palette ? 15 : 6 // header (~2) + footer (+dropdown) + slack
  const tail = rows ? Math.max(rows - reserved, 2) : Number.MAX_SAFE_INTEGER
  // While a turn is open (running, no close yet) the frame keeps a live `working`
  // bottom edge — synthetic, appended to the blocks so `fitStream` budgets for it.
  const lastKind = state.blocks[state.blocks.length - 1]?.kind
  const live: StreamBlock | null =
    running && lastKind !== 'close' ? { kind: 'close', label: 'working', live: true } : null
  const sourceBlocks = live ? [...state.blocks, live] : state.blocks
  const { blocks: visibleBlocks, clipTop, clipBottom } = fitStream(sourceBlocks, tail, state.scroll)
  const center =
    state.blocks.length > 0 ? (
      <Stream
        blocks={visibleBlocks}
        clipTop={clipTop}
        clipBottom={clipBottom}
        running={running}
        phase={phase}
      />
    ) : (
      <EmptyState />
    )

  if (overlayNode) return overlayNode

  return (
    <Box flexDirection="column" height={rows}>
      <TopBar state={state} closePlugin={closePlugin} />
      <Box flexDirection="column" flexGrow={1}>
        <Panes
          layout={state.layout}
          center={center}
          plugins={state.plugins}
          closePlugin={closePlugin}
        />
      </Box>
      <StatusBar
        agentState={state.agentState}
        layoutMode={state.layoutMode}
        grabbing={state.layoutGrabbing}
        palette={palette ? palette.kind : null}
      />
      {palette ? (
        <Palette kind={palette.kind} query={state.input.slice(1)} cursor={palette.cursor} />
      ) : null}
      {state.hitl ? <HitlPrompt hitl={state.hitl} /> : null}
      {/* The input is the LAST rendered line so the terminal cursor (and thus the
          Windows IME anchor, when typing) sits at the prompt rather than at the
          frame's bottom-right corner. */}
      <TextInput
        value={state.input}
        cursor={state.cursor}
        palette={palette ? (palette.kind === '/' ? '/ commands' : '@ files') : null}
      />
    </Box>
  )
}
