// Start a scratch host for the scenarios (never the developer's own 5191).
// Prints the pid and the address; the scenarios read the pid from logs/host.pid.
import { mkdirSync } from 'node:fs'
import { BASE, cfgDir, logDir, startHost, waitHostUp, workDir } from './lib.mjs'

mkdirSync(cfgDir(), { recursive: true })
mkdirSync(workDir(), { recursive: true })
mkdirSync(logDir(), { recursive: true })
const pid = startHost()
const health = await waitHostUp()
console.log(`host pid ${pid} ${BASE} instance ${health.instance}`)
console.log('remember to run the fake endpoint too:')
console.log('  node scripts/desktop-stability/fake-llm.mjs &')
