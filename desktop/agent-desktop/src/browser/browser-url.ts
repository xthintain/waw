/**
 * Turning what the user typed into what the browser should load.
 *
 * The bar behaves like a browser address bar: an address opens directly, a
 * phrase becomes a search. Only http/https (and the blank page) are accepted —
 * a `javascript:` or `file:` paste is not an address, and the Rust side refuses
 * it too. Kept pure so the rules are testable without a webview.
 */
export type BrowserTarget = {
  /** The address the native view is asked to load. */
  url: string
  /** What the input looked like; the bar does not show the search URL. */
  kind: 'url' | 'search'
}

const SEARCH_URL = 'https://www.bing.com/search?q='

/** Origins reserved by the shell; the page view must never load them. */
const RESERVED_HOSTS = new Set(['ipc.localhost', 'tauri.localhost', 'asset.localhost'])

function parsed(value: string, kind: BrowserTarget['kind']): BrowserTarget | null {
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    if (RESERVED_HOSTS.has(url.hostname)) return null
    return { url: url.toString(), kind }
  } catch {
    return null
  }
}

/** `example.com`, `localhost:3000`, `127.0.0.1:8080/x` — not a search phrase. */
function looksLikeHost(text: string): boolean {
  if (/\s/.test(text)) return false
  if (text === 'localhost' || /^localhost[:/]/.test(text)) return true
  if (/^\d{1,3}(\.\d{1,3}){3}(:\d+)?(?:[/?#]|$)/.test(text)) return true
  return /^[^\s/?#]+\.[^\s/?#]+/.test(text)
}

/** Local dev servers are plain http; everything else defaults to https. */
function defaultScheme(text: string): string {
  return /^(localhost|127\.0\.0\.1|\[::1\])(?::|\/|$)/i.test(text) ? 'http' : 'https'
}

export function normalizeBrowserInput(raw: string): BrowserTarget | null {
  const text = raw.trim()
  if (!text) return null
  if (/^about:blank$/i.test(text)) return { url: 'about:blank', kind: 'url' }
  // Any explicit non-http scheme is refused rather than searched: a pasted
  // javascript:/file:/data: URL is a mistake, not a query. `host:port` is not
  // a scheme — the part after the colon there is digits only.
  const scheme = /^[a-z][a-z0-9+.-]*:(.*)$/i.exec(text)
  if (scheme && !/^https?:/i.test(text)) {
    const rest = scheme[1] ?? ''
    if (!/^\d{1,5}(?:[/?#]|$)/.test(rest)) return null
  }
  if (/^https?:\/\//i.test(text)) return parsed(text, 'url')
  if (text.startsWith('//')) return parsed(`${defaultScheme(text.slice(2))}:${text}`, 'url')
  if (looksLikeHost(text)) return parsed(`${defaultScheme(text)}://${text}`, 'url')
  return { url: `${SEARCH_URL}${encodeURIComponent(text)}`, kind: 'search' }
}

/** True for URLs the embedded view is allowed to show (event payloads). */
export function isSafeBrowserUrl(value: string): boolean {
  if (/^about:blank$/i.test(value)) return true
  try {
    const url = new URL(value)
    if (RESERVED_HOSTS.has(url.hostname)) return false
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}
