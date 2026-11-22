#!/usr/bin/env node
import { render } from 'ink'
import { App } from './app.js'
import { disableMouse, enableMouse } from './lib/mouse.js'
import { modeForBackground, queryBackground } from './lib/terminal-theme.js'
import { loadConfig } from './config/index.js'
import { setThemeMode, type ThemeMode } from './theme.js'

// Node writes `ExperimentalWarning: SQLite is an experimental feature` to stderr
// the first time `node:sqlite` is touched (the host's session database, opened by
// `/resume`). Stderr and stdout share the terminal, so the line lands in the
// middle of Ink's frame and stays there: the `/resume` picker opened with the
// warning printed above its header. Keep the default warning handler for
// everything else, and swallow only this one.
{
  const handlers = process.listeners('warning')
  process.removeAllListeners('warning')
  process.on('warning', (warning) => {
    if (warning.name === 'ExperimentalWarning' && /SQLite/i.test(warning.message)) return
    for (const handler of handlers) handler(warning)
  })
}

/**
 * Pick the palette BEFORE the first frame.
 *
 * The app draws over the terminal's own background, so which variant reads is a
 * property of the terminal, not of a preference default. `auto` asks it (OSC 11,
 * at most 120 ms); an explicit `theme: 'dark' | 'light'` in config.json or
 * `WAW_TUI_THEME` skips the round trip. Every failure path — no TTY, no answer,
 * a config that will not load — leaves the dark variant, which is what the app
 * had before this existed.
 */
async function resolveThemeMode(): Promise<void> {
  let configured: ThemeMode | 'auto' = 'auto'
  try {
    configured = loadConfig().theme ?? 'auto'
  } catch {
    // A broken config is the config layer's problem to report, not a reason to
    // fail to start; detection still gives a usable palette.
  }
  if (configured !== 'auto') {
    setThemeMode(configured)
    return
  }
  const bg = await queryBackground({ stdin: process.stdin, stdout: process.stdout })
  setThemeMode(modeForBackground(bg))
}

await resolveThemeMode()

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
