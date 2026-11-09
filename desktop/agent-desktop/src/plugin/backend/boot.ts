/**
 * Boot the plugin UI half once for the app.
 *
 * Kernel halves (tools / modules / MCP) run on tui-host via session.loadPlugins.
 * This process only wires:
 *
 *   source   → host PluginSource (fallback: Vite glob)
 *   host     → createPluginHost()   (surface-store + render-registry)
 *   extras   → createDesktopExtras  (backgrounds / command / settingsSection)
 *
 * `api.capabilities` is { ui, extras } true; tools/modules/servers false.
 * Settings → 插件 switches go through tui-host control when available.
 */
import { useEffect, useState } from 'react'
import { createPluginHost } from './host'
import { loadPlugins, type PluginControl, type PluginEntry } from './loader'
import { createDesktopExtras, removeDesktopExtras, type ExtrasHost } from './extras'
import {
  createPluginCssControl,
  createPluginSettingsHandle,
  createPluginUiControl,
  removePluginSettingsSubscriptions,
} from './ui-controls'
import { removePluginUi } from '../ui-registry'
import { removePluginCss } from '../css-registry'
import { resolvePluginSource } from './sources'
import { bindSlashSource, detectPluginSlash, markSlashDisabled } from '../slash-scan'
import {
  configureTuiHost,
  isTuiHostConnected,
  probeTuiHost,
  tuiFetchPluginFiles,
  tuiPluginControl,
  type TuiPluginFileRow,
} from '../../agent/tui-bridge'

let control: PluginControl | null = null
let entries: PluginEntry[] = []
let hostFiles: TuiPluginFileRow[] = []
const listeners = new Set<() => void>()
let extrasHost: ExtrasHost = {
  getBackground: () => null,
  setBackground: () => {},
}
let booting: Promise<PluginControl> | null = null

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

/** Poll `/health` for a bounded time; the shell may still be starting tsx. */
async function waitForHost(ms: number): Promise<void> {
  await configureTuiHost()
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await probeTuiHost()) return
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
}

/**
 * Load every UI-half plugin. Idempotent — the second call is a no-op, so both
 * React's StrictMode double-invoke and a stray manual call stay safe.
 *
 * `waitForHostMs` matters on a cold start: resolving the source before the host
 * answers falls back to bundled plugins only, and the drop-in ones installed in
 * `~/.waw/tui/plugins` then stay invisible until the next reload. The desktop
 * provider asks for a short wait; in the browser a missing host stays a
 * supported mode and only gets a moment.
 */
export async function bootPlugins(opts: { waitForHostMs?: number } = {}): Promise<PluginControl> {
  if (control) return control
  if (booting) return booting
  booting = (async () => {
    if (opts.waitForHostMs) await waitForHost(opts.waitForHostMs)
    const host = createPluginHost()
    const source = await resolvePluginSource()
    // The kernel owns whether a plugin is on. Feeding that list into the UI
    // loader keeps a disabled plugin's browser half from resurrecting on
    // reload (it used to load unconditionally).
    const initialFiles = await tuiFetchPluginFiles()
    const disabled = initialFiles
      .filter((file) => file.state === 'disabled')
      .map((file) => file.name)
    bindSlashSource(source, disabled)
    const result = await loadPlugins({
      source,
      host,
      disabled,
      servers: () => [],
      addServer: async () => ({
        ok: false,
        reason: 'MCP servers register on tui-host (api.capabilities.servers), not in the browser',
      }),
      extras: (name) =>
        createDesktopExtras(name, {
          getBackground: () => extrasHost.getBackground(),
          setBackground: (background) => extrasHost.setBackground(background),
        }),
      removeExtras: (name) => removeDesktopExtras(name),
      ui: (name) => createPluginUiControl(name),
      css: (name) => createPluginCssControl(name),
      settings: (name) => createPluginSettingsHandle(name),
      removeUi: (name) => removePluginUi(name),
      removeCss: (name) => removePluginCss(name),
      removeSettings: (name) => removePluginSettingsSubscriptions(name),
      capabilities: { tools: false, modules: false, servers: false, ui: true, extras: true },
    })
    control = result.control
    hostFiles = await tuiFetchPluginFiles()
    refreshEntries()
    return control
  })()
  try {
    return await booting
  } finally {
    booting = null
  }
}

/** The loader's per-plugin rows, in load order (UI half). */
export function getPluginEntries(): PluginEntry[] {
  return entries
}

/** Host kernel plugin file rows (authoritative enable/disable). */
export function getHostPluginFiles(): TuiPluginFileRow[] {
  return hostFiles
}

export { detectPluginSlash }

export function subscribePluginEntries(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * Enable / disable: prefer host control (kernel + persistence), then mirror UI half.
 *
 * The two halves must not diverge. When a host is reachable, a failed kernel
 * toggle stops here; when it is not (browser-only mode), the UI half is the
 * whole plugin and still gets toggled.
 */
export async function setPluginEnabled(
  name: string,
  enabled: boolean,
): Promise<{ ok: boolean; reason?: string }> {
  const reachable = isTuiHostConnected() || (await probeTuiHost())
  const hostResult = reachable
    ? await tuiPluginControl(name, enabled ? 'enable' : 'disable')
    : { ok: true }
  if (!hostResult.ok) return { ok: false, reason: hostResult.reason }
  const ui = await bootPlugins()
  const entry = ui.list().find((row) => row.name === name)
  const already = enabled ? entry?.state === 'loaded' : entry?.state === 'disabled'
  const uiResult = already ? { ok: true } : await (enabled ? ui.enable(name) : ui.disable(name))
  if (!uiResult.ok) {
    // Put the kernel back the way it was, so the next host start does not
    // resurrect a plugin the user just switched off (or hide one they enabled).
    if (reachable) await tuiPluginControl(name, enabled ? 'disable' : 'enable')
    return { ok: false, reason: uiResult.reason ?? 'failed to toggle plugin UI' }
  }
  markSlashDisabled(name, !enabled)
  hostFiles = await tuiFetchPluginFiles()
  refreshEntries()
  return { ok: true }
}

/** Reload both halves when possible. */
export async function reloadPlugin(name: string): Promise<{ ok: boolean; reason?: string }> {
  const hostResult = await tuiPluginControl(name, 'reload')
  const ui = await bootPlugins()
  const uiResult = await ui.reload(name)
  hostFiles = await tuiFetchPluginFiles()
  refreshEntries()
  if (hostResult.ok || uiResult.ok) return { ok: true }
  return { ok: false, reason: hostResult.reason ?? uiResult.reason }
}

/** React adapter: UI-half rows as state, booted on mount. */
export function usePluginEntries(): PluginEntry[] {
  const [rows, setRows] = useState<PluginEntry[]>(entries)
  useEffect(() => {
    void bootPlugins()
    setRows(getPluginEntries())
    return subscribePluginEntries(() => setRows(getPluginEntries()))
  }, [])
  return rows
}

/** Host file rows for Settings (kernel authority). */
export function useHostPluginFiles(): TuiPluginFileRow[] {
  const [rows, setRows] = useState<TuiPluginFileRow[]>(hostFiles)
  useEffect(() => {
    void (async () => {
      await bootPlugins()
      setRows(getHostPluginFiles())
    })()
    return subscribePluginEntries(() => setRows(getHostPluginFiles()))
  }, [])
  return rows
}
