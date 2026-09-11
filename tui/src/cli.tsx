#!/usr/bin/env node
import { render } from 'ink'
import { App } from './app.js'

// `exitOnCtrlC: false` so the app controls quit explicitly (ctrl+c is routed in
// the App's key handler). The process-level handlers are a final safety net.
const app = render(<App />, { exitOnCtrlC: false })

let exiting = false
function cleanup() {
  if (exiting) return
  exiting = true
  app.unmount()
  process.exit(0)
}
process.on('SIGINT', cleanup)
process.on('SIGTERM', cleanup)
