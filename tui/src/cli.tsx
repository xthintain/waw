#!/usr/bin/env node
import { render } from 'ink'
import { App } from './app.js'
import { disableMouse, enableMouse } from './lib/mouse.js'

// `exitOnCtrlC: false` so the app controls quit explicitly (ctrl+c is routed in
// the App's key handler). The process-level handlers are a final safety net.
const app = render(<App />, { exitOnCtrlC: false })

// The App renders a synthetic blinking caret in the input row. Hide the native
// terminal cursor so it doesn't sit at the frame's bottom-right — where the
// Windows IME (Chinese input) would otherwise pop its composition window up.
process.stdout.write('\x1b[?25l')

// Mouse wheel reporting (Ink has none of its own). The `exit` hook is what makes
// this safe: the App can leave via process.exit() from anywhere, and a terminal
// left in reporting mode would keep swallowing clicks — so restore on the way
// out no matter who started the exit.
enableMouse()
process.on('exit', () => {
  disableMouse()
})

let exiting = false
function cleanup() {
  if (exiting) return
  exiting = true
  // Restore the terminal cursor before the shell takes back the screen.
  process.stdout.write('\x1b[?25h')
  disableMouse()
  app.unmount()
  process.exit(0)
}
process.on('SIGINT', cleanup)
process.on('SIGTERM', cleanup)
