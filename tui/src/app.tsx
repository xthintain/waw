import { useEffect, useMemo, useReducer, useRef } from 'react'
import { Box, useInput } from 'ink'
import type { Key } from 'ink'
import { appReducer, initialState } from './ui-state/reducer.js'
import type { AppAction } from './ui-state/reducer.js'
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
          dispatch(a)
          if (prompt) feed.run(prompt)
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
  // stream growth or an open dropdown. `stdout.rows` is undefined under the test
  // harness, so the height is left unbounded there (tests are unaffected).
  const rows =
    typeof process.stdout.rows === 'number' && process.stdout.rows > 0
      ? process.stdout.rows
      : undefined
  // Bound the stream to the rows that fit above the footer so a huge block
  // never overflows into the pinned input row. Bounding is by rendered line
  // count (a single multi-line text block can be taller than the viewport),
  // anchoring the newest content at the bottom. `scroll` browses upward.
  const reserved = palette ? 15 : 6 // header (~2) + footer (+dropdown) + slack
  const tail = rows ? Math.max(rows - reserved, 2) : Number.MAX_SAFE_INTEGER
  const { blocks: visibleBlocks, clipTop, clipBottom } = fitStream(state.blocks, tail, state.scroll)
  const center =
    state.blocks.length > 0 ? (
      <Stream blocks={visibleBlocks} clipTop={clipTop} clipBottom={clipBottom} />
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
