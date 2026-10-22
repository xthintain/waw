/**
 * Finding the core manager on disk.
 *
 * `bootstrap()` decides what to do when the manager is missing or broken; this is
 * the "where is it" half, kept separate so the decision can be tested without a
 * filesystem and the scanning can be tested without a decision.
 *
 * WHY THIS IS NOT THE PLUGIN LOADER
 *
 * `loadPlugins` is built for UI plugins: it hands each one a `PluginApi` and a
 * mount contract, and it fails a plugin that does not draw anything. A manager
 * draws nothing — it fills a registry — and loading it through the UI loader would
 * mean giving it a UI handle it must ignore and a mount it must not call.
 *
 * So this scans the same directory for ONE named file and imports it. Same
 * directory, same "no `node_modules` above it" constraint, different contract.
 *
 * WHY A FIXED FILENAME
 *
 * The manager is a fixed point: something must be findable by name before any
 * convention can be negotiated. A `managers/` subdirectory or a manifest would
 * both be conventions the bootstrap would have to know, which is more knowledge
 * in the irreducible part — and it must find the file before any plugin's own
 * ideas about layout are available.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { CoreManagerFactory } from './bootstrap.js'

/** The name the bootstrap looks for. Fixed — see the note above. */
export const CORE_MANAGER_FILE = 'core-manager.plugin.mjs'

/**
 * Load the manager from `dir`, or `undefined` when it is not there.
 *
 * A missing file is NOT an error: it is the normal state of a program with no
 * manager installed, and `bootstrap` has a fallback for exactly that. A file that
 * exists but is broken DOES throw, so the two cases stay distinguishable — the
 * first is "nothing to do", the second is "something is wrong and here is what".
 */
export async function loadCoreManager(dir: string): Promise<CoreManagerFactory | undefined> {
  const path = join(dir, CORE_MANAGER_FILE)
  if (!existsSync(path)) return undefined
  const mod = (await import(/* @vite-ignore */ pathToFileURL(path).href)) as {
    default?: unknown
  }
  // Checked rather than cast: a file whose default export is not a function would
  // otherwise fail later, inside the bootstrap, with a message about calling
  // something undefined — which says nothing about which file is at fault.
  if (typeof mod.default !== 'function') {
    throw new Error(`${CORE_MANAGER_FILE} has no default export function`)
  }
  return mod.default as CoreManagerFactory
}
