/**
 * Safe handling for links rendered in assistant Markdown (SEC-109).
 *
 * The desktop shell is a Tauri webview: a plain `<a href="https://…">` would
 * navigate the main window away from the app (and `javascript:` / `data:` /
 * `file:` links would be even worse). Only explicit http/https/mailto URLs are
 * accepted, and clicks are intercepted: the main webview never follows them.
 */
import { isTauriRuntime } from '../shell/isTauri'

const SAFE_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])

/** Return a normalized safe URL, or null for anything outside http/https/mailto. */
export function safeMarkdownHref(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  // Control characters can hide a scheme (`java\nscript:`); reject outright.
  // eslint-disable-next-line no-control-regex -- rejecting control bytes IS the point
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (!SAFE_PROTOCOLS.has(parsed.protocol)) return null
  return parsed.href
}

/**
 * Controlled open: never assign `location` / follow the anchor. In the desktop
 * shell http(s) links are handed to the built-in browser (a sandboxed child
 * webview); in browser dev they open in a new tab with noopener.
 */
export function openMarkdownLink(raw: unknown): boolean {
  const href = safeMarkdownHref(raw)
  if (!href) return false
  if (isTauriRuntime()) {
    if (href.startsWith('http://') || href.startsWith('https://')) {
      // Lazy: keeps the browser plugin out of the chat chunk until clicked.
      void import('../browser/browser-store')
        .then((store) => store.requestBrowserUrl(href))
        .catch(() => {})
    }
    return true
  }
  try {
    window.open(href, '_blank', 'noopener,noreferrer')
  } catch {
    /* popup blocked: still never navigate the current view */
  }
  return true
}
