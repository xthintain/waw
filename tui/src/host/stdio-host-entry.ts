/** Bootstrap for the stdio host; same link-order reason as http-host-entry.ts. */
import './preflight.js'

void import('./stdio-host.js').catch((err: unknown) => {
  const detail = err instanceof Error ? (err.stack ?? err.message) : String(err)
  process.stderr.write(`[tui-stdio] startup failed: ${detail}\n`)
  process.exit(1)
})
