/**
 * Durable values stored on the TUI host (`meta.sqlite`), not in the webview.
 *
 * The model catalog (which contains API keys) and the per-session model
 * bindings used to exist only in localStorage. Clearing site data, changing the
 * app origin or reinstalling the shell silently emptied them, and an API key is
 * not something a user can retype from memory. The host already owns durable
 * state, so it is the source of truth; `localStorage` stays as a cache for the
 * browser-only dev workflow, where no host is running.
 *
 * Failures are deliberately quiet: no host means browser mode, and the cached
 * copy still works. Callers decide whether a miss matters.
 */
import { getTuiHostBase } from '../agent/tui-host-api'

const STATE_TIMEOUT_MS = 4_000

function timeoutSignal(): AbortSignal | undefined {
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(STATE_TIMEOUT_MS)
    : undefined
}

/** Read one value. `null` covers "absent", "host down" and "malformed". */
export async function readHostState<T>(key: string): Promise<T | null> {
  try {
    const res = await fetch(`${getTuiHostBase()}/state?key=${encodeURIComponent(key)}`, {
      cache: 'no-store',
      signal: timeoutSignal(),
    })
    if (!res.ok) return null
    const data = (await res.json()) as { value?: unknown }
    if (typeof data.value !== 'string' || !data.value) return null
    return JSON.parse(data.value) as T
  } catch {
    return null
  }
}

/** Write one value. Returns false when the host could not take it. */
export async function writeHostState(key: string, value: unknown): Promise<boolean> {
  try {
    const res = await fetch(`${getTuiHostBase()}/state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, value: JSON.stringify(value) }),
      signal: timeoutSignal(),
    })
    return res.ok
  } catch {
    return false
  }
}
