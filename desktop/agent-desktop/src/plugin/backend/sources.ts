import type { PluginFactory, PluginSource } from './loader'
import { PLUGIN_SUFFIX } from './loader'

/**
 * The bundled plugin source: every `src/plugins/*.plugin.mjs` Vite can see.
 *
 * The TUI loader scans a directory with `node:fs`; a browser build has no
 * directory, so discovery is `import.meta.glob` — a build-time scan with the
 * same marker rule (`.plugin.mjs`), and the same guarantee that a helper file
 * beside a plugin is not mistaken for a broken plugin.
 *
 * `fresh` cannot force a re-read here (a bundled module is what the build
 * shipped); the factory is re-run either way, which is what takes effect — the
 * same limitation the PluginSource contract documents.
 */
const modules = import.meta.glob('/src/plugins/*.plugin.mjs')

export function bundledSource(): PluginSource {
  return {
    list() {
      return Object.keys(modules)
        .map((path) => path.split('/').pop() ?? path)
        .filter((file) => file.endsWith(PLUGIN_SUFFIX))
        .map((file) => file.slice(0, -PLUGIN_SUFFIX.length))
        .sort()
    },
    async import(name) {
      const path = `/src/plugins/${name}${PLUGIN_SUFFIX}`
      const loader = modules[path]
      if (!loader) throw new Error(`no bundled plugin named "${name}"`)
      // A .mjs plugin is untyped by construction; the factory signature is the
      // loader's contract, checked at call time (typeof mod.default !== 'function').
      return (await loader()) as { default?: PluginFactory }
    },
  }
}
