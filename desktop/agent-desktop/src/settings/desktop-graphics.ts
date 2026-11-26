/**
 * Desktop-only graphics preference (WebKitGTK DMABUF renderer).
 *
 * Kept out of `app-settings` because Rust must read it before the webview
 * exists: localStorage is not available until after the page boots. The value
 * lives in `~/.config/waw/desktop.json`, and changing it needs a restart.
 */
import { invoke, isTauri } from '@tauri-apps/api/core'
import { looksLikeWindows } from '../lib/platform'

export type GraphicsPrefs = {
  webkitDmabuf: boolean
  dmabufActive: boolean
  envOverride: string | null
  restartRequired: boolean
  /** Set when the preference is on but this launch had to use the compat path. */
  fallback?: string | null
  /** False on a webview without a WebKitGTK renderer (the Windows shell). */
  supported: boolean
}

/**
 * True in the packaged shell on Linux, where the DMABUF renderer exists.
 *
 * Windows runs WebView2, which has no equivalent renderer, so the row is hidden
 * instead of offering a switch that nothing reads. A browser dev session is
 * false as well; the settings panel decides separately whether to show the
 * label-only placeholder there.
 */
export function graphicsSupported(): boolean {
  return isTauri() && !looksLikeWindows(navigator.userAgent)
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
