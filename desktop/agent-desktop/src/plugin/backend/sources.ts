import type { PluginFactory, PluginSource } from './loader'
import { PLUGIN_SUFFIX } from './loader'
import { PLUGIN_API_CONTRACT } from './api'
import { getTuiHostBase } from '../../agent/tui-host-api'
import { pushNotice } from '../../lib/app-notice'

/**
 * Plugin discovery for the desktop UI half.
 *
 * Prefer Vite-bundled modules for plugins that ship under `src/plugins/` so
 * app-relative imports (`.tsx` / settings panels) resolve. Drop-in plugins from
 * tui-host are loaded as real ESM URLs (`/plugin-modules/…`) so sibling
 * relative imports like `./websearch-core.mjs` keep working — blob: URLs cannot
 * resolve those.
 */

const bundledModules = import.meta.glob('/src/plugins/*.plugin.mjs')

/** One stamp per page load so a reload picks up edited drop-in plugins. */
const hostModuleStamp = Date.now()

function bundledNames(): string[] {
  return Object.keys(bundledModules)
    .map((path) => path.split('/').pop() ?? path)
    .filter((file) => file.endsWith(PLUGIN_SUFFIX))
    .map((file) => file.slice(0, -PLUGIN_SUFFIX.length))
    .sort()
}

export function bundledSource(): PluginSource {
  return {
    list() {
      return bundledNames()
    },
    async import(name) {
      const path = `/src/plugins/${name}${PLUGIN_SUFFIX}`
      const loader = bundledModules[path]
      if (!loader) throw new Error(`no bundled plugin named "${name}"`)
      return (await loader()) as { default?: PluginFactory }
    },
  }
}

async function fetchHostPluginNames(base: string): Promise<string[] | null> {
  try {
    const res = await fetch(`${base}/plugin-files`)
    if (!res.ok) return null
    const data = (await res.json()) as {
      files?: Array<{ name: string }>
      contract?: string
    }
    // The host half runs the same file with a different API surface. Loading
    // its files against an incompatible contract would fail at import time with
    // an unrelated error, or worse, half-work; name the real reason instead.
    if (typeof data.contract === 'string' && data.contract !== PLUGIN_API_CONTRACT) {
      pushNotice(
        'plugin-contract',
        `插件协议不一致：宿主 ${data.contract}，桌面 ${PLUGIN_API_CONTRACT}。已跳过宿主插件文件。`,
      )
      return null
    }
    return (data.files ?? []).map((f) => f.name).sort()
  } catch {
    return null
  }
}

/** No plugins at all — what a session without a reachable kernel offers. */
const EMPTY_SOURCE: PluginSource = {
  list: () => [],
  async import(name) {
    throw new Error(`no plugin named "${name}"`)
  },
}

/**
 * Resolve the UI-half source.
 *
 * The KERNEL is the authority on which plugins are installed: `/plugin-files`
 * reports the `.plugin.mjs` files the host actually found (its own config
 * directory, then the install's extras). A module bundled under `src/plugins/`
 * is only the BROWSER HALF of such a plugin — never an installation of its own.
 * Listing bundled names unconditionally is what put plugins nobody installed
 * into 设置 → 插件, so the two are no longer unioned.
 *
 * Bundling still matters where the browser half is needed: `remote-agent` draws
 * its panel from app components (`../components/...`), which only resolve in the
 * Vite graph. Installing it (copy its files into `~/.waw/tui/plugins`) makes the
 * kernel report it, and this source then serves the bundled module.
 */
export async function resolvePluginSource(): Promise<PluginSource> {
  const bundled = bundledSource()
  const bundledSet = new Set(bundled.list())
  const base = getTuiHostBase()
  const hostNames = await fetchHostPluginNames(base)

  if (!hostNames) return EMPTY_SOURCE

  return {
    list: () => [...hostNames],
    async import(name, fresh) {
      // Bundled: Vite graph resolves `../components/...` and `@tauri-apps/*`.
      if (bundledSet.has(name)) {
        return bundled.import(name, fresh)
      }
      // Drop-in (~/.waw/tui/plugins): HTTP ESM so `./sibling.mjs` resolves.
      // Use absolute http URL when base is relative (`/tui-host`) so the browser
      // does not treat it as a Vite-analyzed bare specifier.
      const path = `${base}/plugin-modules/${name}${PLUGIN_SUFFIX}`
      const url =
        (path.startsWith('http') ? path : `${window.location.origin}${path}`) +
        `?t=${fresh ? Date.now() : hostModuleStamp}`
      return (await import(/* @vite-ignore */ url)) as { default?: PluginFactory }
    },
  }
}
