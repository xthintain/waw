import { useReducer } from 'react'
import { Box } from 'ink'
import { appReducer, initialState } from './ui-state/reducer.js'
import { demoBlocks } from './ui-state/feed.js'
import { MenuBar } from './shell/MenuBar.js'
import { TopBar } from './shell/TopBar.js'
import { StatusBar } from './shell/StatusBar.js'
import { Stream } from './stream/Stream.js'
import { EmptyState } from './stream/EmptyState.js'
import { TextInput } from './input/TextInput.js'

function demoState() {
  return { ...initialState(), agentState: 'run' as const }
}

/**
 * The TUI root. Renders the top framework, the living stream (or the first-run
 * empty panel when there are no blocks), the prompt, and the shortcut bar.
 * Data source is the stub feed — the real service feed is deferred.
 */
export function App({ demo = true }: { demo?: boolean }) {
  const [state] = useReducer(appReducer, undefined, demoState)
  const blocks = demo ? demoBlocks() : []
  return (
    <Box flexDirection="column">
      <MenuBar />
      <TopBar state={state} />
      {blocks.length > 0 ? <Stream blocks={blocks} /> : <EmptyState />}
      <TextInput value="" />
      <StatusBar />
    </Box>
  )
}
