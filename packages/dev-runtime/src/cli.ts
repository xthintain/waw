#!/usr/bin/env node
import { runDbInit } from './db-init.js'
import { runDbServe } from './db-serve.js'
import { runSetup } from './setup.js'
import { runStart } from './start.js'
import { runStatus, runStop } from './stop.js'

async function main(): Promise<void> {
  const args = process.argv.slice(2).filter((a) => a !== '--')
  const cmd = args[0] ?? 'help'
  switch (cmd) {
    case 'setup':
      await runSetup()
      break
    case 'start':
      await runStart()
      break
    case 'stop':
      await runStop()
      break
    case 'status':
      runStatus()
      break
    case 'db-init':
      await runDbInit()
      break
    case 'db-serve':
      await runDbServe()
      break
    case 'help':
    case '--help':
    case '-h':
      console.log(`Usage: waw-runtime <setup|start|stop|status|db-init|db-serve>

  setup     Create .env if missing, prepare embedded PG, prisma db push
  start     Start PG (if needed) + services + single entry proxy
  stop      Stop orchestrator / child processes
  status    Print .waw/runtime.json
  db-init   Ensure Postgres + prisma db push (one-shot; stops embedded after)
  db-serve  Ensure Postgres + push, then hold process (systemd waw-postgres)
`)
      break
    default:
      console.error(`Unknown command: ${cmd}`)
      process.exit(1)
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? (err.stack ?? err.message) : err)
  process.exit(1)
})
