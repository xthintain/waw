/**
 * Boot the plugin backend once for the app.
 *
 * Wires the TUI loader (faithful copy) to the desktop's seams:
 *
 *   source   → bundledSource()      (src/plugins/*.plugin.mjs via Vite glob)
 *   host     → createPluginHost()   (surface-store + render-registry)
 *   extras   → createDesktopExtras  (backgrounds / command / settingsSection)
 *
 * and exposes the loader's control list reactively so the Settings → 插件
 * section can render real loaded/disabled/failed rows with working switches.
 */
import { useEffect, useState } from 'react'
import { createPluginHost } from './host'
import { loadPlugins, type PluginControl, type PluginEntry } from './loader'
import { createDesktopExtras, removeDesktopExtras, type ExtrasHost } from './extras'
import { bundledSource } from './sources'

let control: PluginControl | null = null
let entries: PluginEntry[] = []
const listeners = new Set<() => void>()
let extrasHost: ExtrasHost = {
  getBackground: () => null,
  setBackground: () => {},
}

function emit() {
  for (const listener of listeners) listener()
}

function refreshEntries() {
  entries = control?.list() ?? []
  emit()
}

/** Register the store-backed controls plugins' extras talk to. */
export function setExtrasHost(host: ExtrasHost) {
  extrasHost = host
}

/**
 * Load every bundled plugin. Idempotent — the second call is a no-op, so both
 * React's StrictMode double-invoke and a stray manual call stay safe.
 */
export async function bootPlugins(): Promise<PluginControl> {
  if (control) return control
  const host = createPluginHost()
  const result = await loadPlugins({
    source: bundledSource(),
    host,
    servers: () => [],
    addServer: async () => ({
      ok: false,
      reason: '桌面壳暂未接入插件 Hub，无法声明工具服务器',
    }),
    extras: (name) =>
      createDesktopExtras(name, {
        getBackground: () => extrasHost.getBackground(),
        setBackground: (background) => extrasHost.setBackground(background),
      }),
    removeExtras: (name) => removeDesktopExtras(name),
  })
  control = result.control
  refreshEntries()
  return control
}

/** The loader's per-plugin rows, in load order. */
export function getPluginEntries(): PluginEntry[] {
  return entries
}

export function subscribePluginEntries(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Enable / disable one plugin, then refresh the rows subscribers see. */
export async function setPluginEnabled(
  name: string,
  enabled: boolean,
): Promise<{ ok: boolean; reason?: string }> {
  const result = await bootPlugins()
  const outcome = enabled ? await result.enable(name) : await result.disable(name)
  refreshEntries()
  return outcome
}

/** React adapter: loader rows as state, booted on mount. */
export function usePluginEntries(): PluginEntry[] {
  const [rows, setRows] = useState<PluginEntry[]>(entries)
  useEffect(() => {
    void bootPlugins()
    setRows(getPluginEntries())
    return subscribePluginEntries(() => setRows(getPluginEntries()))
  }, [])
  return rows
}
