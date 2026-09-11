// Dev utility: render <App/> to an ANSI-stripped frame so the chrome is reviewable
// in a plain shell. Not part of the app build. Run: pnpm --filter @waw/tui preview
/* eslint-disable no-console */
import React from 'react'
import { render } from 'ink-testing-library'
import { App } from '../src/app.js'

const ESC = String.fromCharCode(27)
// ANSI CSI color (\x1b[<n>m) + OSC title (\x1b]...) sequences. Built via the RegExp
// constructor so the control chars are not in a regex literal (satisfies no-control-regex).
const csi = new RegExp(ESC + '\\[[0-9;]*m', 'g')
const osc = new RegExp(ESC + '\\][^\\x07]*\\x07', 'g')
const strip = (s: string) => s.replace(csi, '').replace(osc, '')

const frame = async (demo: boolean) => {
  const { lastFrame, unmount } = render(<App demo={demo} />)
  // Wait a tick so the feed-driven `pluginMount` mount flushes — the demo
  // plugin's topbar widget / docked pane only appear in the frame after the
  // boot `subscribe` emits them.
  await new Promise((r) => setTimeout(r, 60))
  const out = strip(lastFrame() ?? '')
  unmount()
  return out
}

const demo = await frame(true)
const empty = await frame(false)
console.log('===== DEMO (live stream) =====')
console.log(demo)
console.log()
console.log('===== EMPTY (first run, T0) =====')
console.log(empty)
process.exit(0)
