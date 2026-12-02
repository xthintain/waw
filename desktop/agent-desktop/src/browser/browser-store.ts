/**
 * The desktop's half of the embedded browser.
 *
 * One native child webview is shared by the standard-mode side pane and the
 * focus-mode stage. This store is the only owner of its address/title/loading
 * state: both placements read the same snapshot, so moving between them does
 * not reset the page, and an event that arrives while the other placement is
 * mounted is not lost.
 *
 * Outside Tauri (plain Vite at :5190) every command is a no-op and the pane
 * shows a notice; the layout can still be checked in a browser.
 */
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { pushNotice } from '../lib/app-notice'
import { readPluginSettings } from '../plugin/registry'
import { isTauriRuntime } from '../shell/isTauri'
import { isSafeBrowserUrl, normalizeBrowserInput } from './browser-url'

export const BROWSER_PLUGIN_ID = 'waw.browser'
/** Namespaced keys the plugin registry hands out for this plugin. */
export const BROWSER_PANE_ID = `pane:${BROWSER_PLUGIN_ID}:browser`
export const BROWSER_SURFACE_ID = `plugin:${BROWSER_PLUGIN_ID}:browser`
export const DEFAULT_BROWSER_HOMEPAGE = 'https://www.bing.com/'

export type BrowserSnapshot = {
  created: boolean
  url: string
  title: string
  loading: boolean
  error: string | null
  /** Loopback DevTools-protocol port (Windows/WebView2 only; 0 = none). */
  cdpPort: number | null
  /** A URL waiting for the viewport to exist (new-window before first open). */
  pendingUrl: string | null
}

export type BrowserRect = { x: number; y: number; width: number; height: number }
export type BrowserPlacement = 'side' | 'stage'
export type BrowserAction = 'back' | 'forward' | 'reload' | 'stop'

type BrowserInfo = { url: string; cdpPort: number; created: boolean }

let state: BrowserSnapshot = {
  created: false,
  url: '',
  title: '',
  loading: false,
  error: null,
  cdpPort: null,
  pendingUrl: null,
}
let version = 0
const listeners = new Set<() => void>()

function set(patch: Partial<BrowserSnapshot>): void {
  let changed = false
  for (const key of Object.keys(patch) as (keyof BrowserSnapshot)[]) {
    if (state[key] !== patch[key]) {
      changed = true
      break
    }
  }
  if (!changed) return
  state = { ...state, ...patch }
  version += 1
  for (const listener of listeners) listener()
}

export function subscribeBrowser(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getBrowserVersion(): number {
  return version
}

export function browserSnapshot(): BrowserSnapshot {
  return state
}

export function browserHomepage(): string {
  const value = readPluginSettings(BROWSER_PLUGIN_ID).homepage
  return typeof value === 'string' && value.trim() ? value.trim() : DEFAULT_BROWSER_HOMEPAGE
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export function browserRectOf(rect: {
  x: number
  y: number
  width: number
  height: number
}): BrowserRect {
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
}

let bridgeStarted = false

/**
 * Subscribe to the native view's events. Called once at boot, before render:
 * a reload keeps the native child alive, so the first act is to hide the
 * orphan view and re-read what it was showing.
 */
export function initBrowserBridge(): void {
  if (bridgeStarted || !isTauriRuntime()) return
  bridgeStarted = true

  void listen<{ kind: string; url: string }>('browser:state', (event) => {
    const { kind, url } = event.payload
    if (kind === 'new-window') {
      openOrQueue(url)
      return
    }
    if (kind === 'loading') set({ created: true, url, loading: true, error: null })
    if (kind === 'loaded') set({ url, loading: false })
  })
  void listen<string>('browser:title', (event) => set({ title: event.payload }))
  void listen<{ url: string; path: string | null; success: boolean }>(
    'browser:download-finished',
    (event) => {
      const { url, path, success } = event.payload
      pushNotice(
        'browser-download',
        success ? `下载完成：${path ?? '下载目录'}` : `下载失败：${url}`,
      )
    },
  )

  // Hide first, then reconcile: after a page reload the native child is still
  // painted above the DOM until the new UI says where it belongs.
  void invoke('browser_hide').catch(() => {})
  void invoke<BrowserInfo>('browser_info')
    .then((info) => {
      set({
        created: info.created,
        url: info.url,
        cdpPort: info.cdpPort > 0 ? info.cdpPort : null,
      })
    })
    .catch(() => {})
}

export async function openBrowser(input: string, bounds: BrowserRect): Promise<void> {
  const target = normalizeBrowserInput(input)
  if (!target) {
    set({ error: '无法识别的地址' })
    return
  }
  if (!isTauriRuntime()) {
    set({ error: '内置浏览器仅在桌面应用中可用' })
    return
  }
  set({ error: null, loading: true, pendingUrl: null })
  try {
    const info = await invoke<BrowserInfo>('browser_open', {
      url: target.url,
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
    })
    set({
      created: true,
      url: info.url || target.url,
      cdpPort: info.cdpPort > 0 ? info.cdpPort : null,
      loading: true,
    })
  } catch (err) {
    set({ error: errorText(err), loading: false })
  }
}

export async function navigateBrowser(input: string): Promise<void> {
  const target = normalizeBrowserInput(input)
  if (!target) {
    set({ error: '无法识别的地址' })
    return
  }
  if (!isTauriRuntime()) {
    set({ error: '内置浏览器仅在桌面应用中可用' })
    return
  }
  if (!state.created) {
    set({ pendingUrl: target.url })
    return
  }
  set({ error: null, loading: true })
  try {
    await invoke('browser_navigate', { url: target.url })
  } catch (err) {
    set({ error: errorText(err), loading: false })
  }
}

/** A URL from a new-window event or another plugin: queue it until there is a view. */
export function requestBrowserUrl(url: string): void {
  openOrQueue(url)
}

function openOrQueue(url: string): void {
  if (!isSafeBrowserUrl(url)) return
  if (state.created) void navigateBrowser(url)
  else set({ pendingUrl: url })
}

export function takePendingBrowserUrl(): string | null {
  const pending = state.pendingUrl
  if (pending) set({ pendingUrl: null })
  return pending
}

export async function browserAction(action: BrowserAction): Promise<void> {
  if (!isTauriRuntime() || !state.created) return
  try {
    await invoke('browser_action', { action })
  } catch (err) {
    set({ error: errorText(err) })
  }
}

export async function syncBrowserBounds(bounds: BrowserRect): Promise<void> {
  if (!isTauriRuntime()) return
  try {
    await invoke('browser_bounds', {
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
    })
  } catch {
    /* the view can be closed between a frame and the call */
  }
}

export async function showBrowser(): Promise<void> {
  if (!isTauriRuntime()) return
  try {
    await invoke('browser_show')
  } catch {
    /* not created yet */
  }
}

export async function hideBrowser(): Promise<void> {
  if (!isTauriRuntime()) return
  try {
    await invoke('browser_hide')
  } catch {
    /* already gone */
  }
}

let owner: BrowserPlacement | null = null

/** The placement currently showing the view; the last one wins. */
export function claimBrowser(placement: BrowserPlacement): void {
  owner = placement
}

export function releaseBrowser(placement: BrowserPlacement): void {
  if (owner !== placement) return
  owner = null
  void hideBrowser()
}

export function browserOwnedBy(placement: BrowserPlacement): boolean {
  return owner === placement
}

/** The placement that currently owns the view, or null while none is mounted. */
export function browserOwner(): BrowserPlacement | null {
  return owner
}
