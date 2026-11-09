/**
 * Runs before every other import of the host entry point.
 *
 * Imported first on purpose: a static `import` of `node:sqlite` on an old Node
 * throws while the module graph is being evaluated, so the version check has to
 * happen in a module that is evaluated before the session module. `preflight.js`
 * is that module.
 */
import { nodeVersionSupported } from './node-version.js'

export function preflightNode(): void {
  const verdict = nodeVersionSupported(process.versions.node)
  if (verdict.ok) return
  process.stderr.write(`[tui-host] ${verdict.message}\n`)
  process.exit(1)
}

preflightNode()
