#!/usr/bin/env node
import { render } from 'ink'
import { App } from './app.js'

// No service yet (interface deferred) — render the design-board demo session.
const app = render(<App />)

let exiting = false
process.on('SIGINT', () => {
  if (exiting) process.exit(0)
  exiting = true
  app.unmount()
})
