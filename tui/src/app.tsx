import { useEffect, useMemo, useReducer, useRef } from 'react'
import { Box, useInput } from 'ink'
import type { Key } from 'ink'
import { appReducer, initialState } from './ui-state/reducer.js'
import type { AppAction } from './ui-state/reducer.js'
import { demoState, localFeed } from './ui-state/feed.js'
import { keyToActions } from './input/keys.js'
import type { KeyEvent } from './input/keys.js'
import { starters } from './stream/starters.js'
import { loadLayout, saveLayout } from './store/layout-store.js'
import { MenuBar } from './shell/MenuBar.js'
import { TopBar } from './shell/TopBar.js'
import { StatusBar } from './shell/StatusBar.js'
import { Stream } from './stream/Stream.js'
import { EmptyState } from './stream/EmptyState.js'
import { TextInput } from './input/TextInput.js'
import { Palette } from './input/palette.js'
import { Panes } from './panes/panes.js'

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
 * here is frontend interactivity.
 */
export function App({ demo = false }: { demo?: boolean }) {
  const [state, dispatch] = useReducer(appReducer, undefined, () =>
    demo ? demoState() : initialState(),
  )
  const stateRef = useRef(state)
  stateRef.current = state

  // Feed: the stream's event source. Subscribe once; submit drives it.
  const feed = useMemo(() => localFeed(), [])
  useEffect(() => feed.subscribe((block) => dispatch({ type: 'append', block })), [feed])

  // Layout persistence: hydrate once, then save on reorder/dock changes.
  useEffect(() => {
    const loaded = loadLayout()
    if (loaded)
      dispatch({ type: 'hydrateLayout', chipOrder: loaded.chipOrder, panes: loaded.panes })
  }, [])
  useEffect(() => {
    saveLayout({ chipOrder: state.chipOrder, panes: state.layout.panes })
  }, [state.chipOrder, state.layout.panes])

  // Starter-prompt picker: up/down on an empty first-run view fills a suggestion.
  const starterIdx = useRef(0)

  useInput((input, key) => {
    const ev = toKeyEvent(input, key)
    if (ev.ctrl && (ev.text === 'c' || ev.text === 'C')) {
      feed.cancel()
      process.exit(0)
    }
    const s = stateRef.current
    if (
      s.blocks.length === 0 &&
      s.input === '' &&
      !s.palette &&
      !s.layoutMode &&
      s.menu.active === null
    ) {
      if (ev.upArrow || ev.downArrow) {
        starterIdx.current =
          (starterIdx.current + (ev.upArrow ? -1 : 1) + starters.length) % starters.length
        dispatch({ type: 'setInput', value: starters[starterIdx.current]!.text })
        return
      }
    }
    const actions: AppAction[] = keyToActions(ev, s)
    for (const a of actions) {
      if (a.type === 'submit') {
        const prompt = s.input.trim()
        dispatch(a)
        if (prompt) feed.run(prompt)
      } else {
        dispatch(a)
      }
    }
  })

  const palette = state.palette
  const center =
    state.blocks.length > 0 ? (
      <Stream blocks={state.blocks} scroll={state.scroll} />
    ) : (
      <EmptyState focused={starterIdx.current} />
    )

  return (
    <Box flexDirection="column">
      <MenuBar active={state.menu.active} open={state.menu.open} cursor={state.menu.cursor} />
      <TopBar state={state} />
      <Panes layout={state.layout} center={center} />
      {palette ? (
        <Palette kind={palette.kind} query={state.input.slice(1)} cursor={palette.cursor} />
      ) : null}
      <TextInput
        value={state.input}
        cursor={state.cursor}
        palette={palette ? (palette.kind === '/' ? '/ commands' : '@ files') : null}
      />
      <StatusBar
        agentState={state.agentState}
        layoutMode={state.layoutMode}
        grabbing={state.layoutGrabbing}
        palette={palette ? palette.kind : null}
      />
    </Box>
  )
}
