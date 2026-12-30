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
  isTuiHostConnected,
  probeTuiHost,
  tuiFetchPluginFiles,
  tuiPluginControl,
  tuiPostPluginLog,
  type TuiPluginFileRow,
} from '../../agent/tui-host-api'
import { configureTuiHost } from '../../agent/tui-host-transport'
import { logPlugin, setPluginLogReporter } from '../plugin-log-store'

let control: PluginControl | null = null
let controlLoadedEmpty = false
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

/**
 * Load every UI-half plugin. Idempotent — the second call is a no-op, so both
 * React's StrictMode double-invoke and a stray manual call stay safe.
 *
 * The caller decides whether the host is up yet: resolving the source before
 * it answers falls back to bundled plugins only, and drop-in ones installed in
 * `~/.waw/tui/plugins` then stay invisible until the next reload.
 */
export async function bootPlugins(): Promise<PluginControl> {
  if (control && !controlLoadedEmpty) return control
  if (booting) return booting
  setPluginLogReporter((entry) => void tuiPostPluginLog(entry))
  booting = (async () => {
    const t0 = Date.now()
    // Ensure Tauri IPC has populated `hostToken` and `base` before the very
    // first `/plugin-files` request; otherwise WebKitGTK rejects the
    // unauthenticated request with "Load failed" and bootPlugins caches EMPTY_SOURCE.
    await configureTuiHost()
    const host = createPluginHost()
    const source = await resolvePluginSource()
    // The kernel owns whether a plugin is on. Feeding that list into the UI
    // loader keeps a disabled plugin's browser half from resurrecting on
    // reload (it used to load unconditionally).
    const initialFiles = await tuiFetchPluginFiles()
    const disabled = initialFiles
      .filter((file) => file.state === 'disabled')
      .map((file) => file.name)
    logPlugin({
      level: 'info',
      stage: 'discover',
      message: `桌面插件启动发现完成 (源 ${source.list().length} 个，宿主文件 ${initialFiles.length} 个，禁用 ${disabled.length} 个)`,
      detail: JSON.stringify({
        sourceList: source.list(),
        initialFiles: initialFiles.map((file) => ({
          name: file.name,
          state: file.state,
          reason: file.reason,
        })),
        disabled,
      }),
    })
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
    logPlugin({
      level: result.failed.length > 0 ? 'warn' : 'info',
      stage: 'mount',
      message: `桌面插件启动汇总: loaded=${result.loaded.length} disabled=${result.disabled.length} failed=${result.failed.length}`,
      detail: JSON.stringify({
        loaded: result.loaded,
        disabled: result.disabled,
        failed: result.failed,
      }),
      durationMs: Date.now() - t0,
    })
    control = result.control
    hostFiles = await tuiFetchPluginFiles()
    controlLoadedEmpty = source.list().length === 0 && hostFiles.length === 0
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
  const op = enabled ? 'enable' : 'disable'
  const reachable = isTuiHostConnected() || (await probeTuiHost())
  const hostResult = reachable ? await tuiPluginControl(name, op) : { ok: true }
  if (!hostResult.ok) {
    logPlugin({
      level: 'warn',
      stage: 'control',
      plugin: name,
      message: `宿主${enabled ? '启用' : '禁用'}插件失败`,
      detail: JSON.stringify({ op, reachable, hostResult }),
    })
    return { ok: false, reason: hostResult.reason }
  }
  const ui = await bootPlugins()
  const entry = ui.list().find((row) => row.name === name)
  const already = enabled ? entry?.state === 'loaded' : entry?.state === 'disabled'
  const uiResult = already ? { ok: true } : await (enabled ? ui.enable(name) : ui.disable(name))
  if (!uiResult.ok) {
    // Put the kernel back the way it was, so the next host start does not
    // resurrect a plugin the user just switched off (or hide one they enabled).
    logPlugin({
      level: 'warn',
      stage: 'control',
      plugin: name,
      message: reachable
        ? `UI ${enabled ? '启用' : '禁用'}插件失败，正在回滚宿主状态`
        : `UI ${enabled ? '启用' : '禁用'}插件失败`,
      detail: JSON.stringify({ op, reachable, hostResult, uiResult, rolledBack: reachable }),
    })
    if (reachable) await tuiPluginControl(name, enabled ? 'disable' : 'enable')
    return { ok: false, reason: uiResult.reason ?? 'failed to toggle plugin UI' }
  }
  logPlugin({
    level: 'info',
    stage: 'control',
    plugin: name,
    message: `插件已${enabled ? '启用' : '禁用'}`,
    detail: JSON.stringify({ op, reachable, already, hostResult, uiResult }),
  })
  markSlashDisabled(name, !enabled)
  hostFiles = await tuiFetchPluginFiles()
  refreshEntries()
  return { ok: true }
}

/** Reload both halves when possible. */
export async function reloadPlugin(name: string): Promise<{ ok: boolean; reason?: string }> {
  const hostResult = await tuiPluginControl(name, 'reload')
  await configureTuiHost()
  if (control && (controlLoadedEmpty || !control.list().some((row) => row.name === name))) {
    control = null
    controlLoadedEmpty = false
  }
  const ui = await bootPlugins()
  const uiResult = await ui.reload(name)
  const ok = hostResult.ok || uiResult.ok
  logPlugin({
    level: ok ? (hostResult.ok && uiResult.ok ? 'info' : 'warn') : 'error',
    stage: 'control',
    plugin: name,
    message: ok ? '重载插件完成' : '重载插件失败',
    detail: JSON.stringify({ op: 'reload', hostResult, uiResult }),
  })
  hostFiles = await tuiFetchPluginFiles()
  refreshEntries()
  if (ok) return { ok: true }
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
