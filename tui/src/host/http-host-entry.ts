/**
 * Bootstrap for the HTTP host.
 *
 * The version preflight must run before ANY module in the graph imports
 * `node:sqlite`. An unknown builtin fails at link time — before any module
 * evaluates — so a static `import './preflight.js'` placed first inside
 * `http-host.ts` is already too late. This file deliberately has no other
 * static imports: the server is loaded only after the preflight returned.
 */
import './preflight.js'

void import('./http-host.js').catch((err: unknown) => {
  const detail = err instanceof Error ? (err.stack ?? err.message) : String(err)
  process.stderr.write(`[tui-host] startup failed: ${detail}\n`)
  process.exit(1)
})
