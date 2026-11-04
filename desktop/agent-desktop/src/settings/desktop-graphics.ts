/**
 * Desktop-only graphics preference (WebKitGTK DMABUF renderer).
 *
 * Kept out of `app-settings` because Rust must read it before the webview
 * exists: localStorage is not available until after the page boots. The value
 * lives in `~/.config/waw/desktop.json`, and changing it needs a restart.
 */
import { invoke, isTauri } from '@tauri-apps/api/core'

export type GraphicsPrefs = {
  webkitDmabuf: boolean
  dmabufActive: boolean
  envOverride: string | null
  restartRequired: boolean
  /** Set when the preference is on but this launch had to use the compat path. */
  fallback?: string | null
}

export function graphicsSupported(): boolean {
  return isTauri()
}

export async function fetchGraphicsPrefs(): Promise<GraphicsPrefs | null> {
  if (!isTauri()) return null
  return invoke<GraphicsPrefs>('desktop_graphics_prefs')
}

export async function setWebkitDmabuf(enabled: boolean): Promise<GraphicsPrefs> {
  return invoke<GraphicsPrefs>('set_webkit_dmabuf', { enabled })
}

export async function restartDesktopApp(): Promise<void> {
  await invoke('restart_app')
}
