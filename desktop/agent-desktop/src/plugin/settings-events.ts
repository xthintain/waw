/**
 * One signal for "a plugin's settings changed".
 *
 * Two sources feed it: `writePluginSetting` (this window, including a plugin
 * calling `api.settings.set`) and the `storage` event (another window/tab of the
 * same app). UI and CSS registries subscribe, so a gated contribution flips the
 * moment its setting changes — no reload and no `onChange` bookkeeping.
 */
export type SettingsListener = (pluginId?: string) => void

export const PLUGIN_SETTINGS_PREFIX = 'waw:plugin:settings:'

let version = 0
const listeners = new Set<SettingsListener>()

export function notifySettingsChanged(pluginId?: string): void {
  version += 1
  // One plugin's subscriber throwing must not stop the others (or the UI/CSS
  // refresh that follows it), and must not escape into the writer.
  for (const listener of [...listeners]) {
    try {
      listener(pluginId)
    } catch (error) {
      // eslint-disable-next-line no-console -- plugin author needs the reason
      console.error('[plugin] settings subscriber failed:', error)
    }
  }
}

export function subscribeSettings(listener: SettingsListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getSettingsVersion(): number {
  return version
}

/** Cross-window: the browser fires `storage` only in the OTHER windows. */
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (event) => {
    if (!event.key || !event.key.startsWith(PLUGIN_SETTINGS_PREFIX)) return
    notifySettingsChanged(event.key.slice(PLUGIN_SETTINGS_PREFIX.length))
  })
}
