import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (command: string) => {
    if (command === 'tui_host_auth') return { port: 5191, token: 'host-secret' }
    if (command === 'tui_host_port') return 5191
    return false
  }),
}))

import {
  configureTuiHost,
  getTuiHostBase,
  getTuiHostToken,
  probeTuiHost,
} from './tui-host-transport'

const originalFetch = globalThis.fetch
const originalWindow = (globalThis as { window?: unknown }).window

afterEach(() => {
  globalThis.fetch = originalFetch
  ;(globalThis as { window?: unknown }).window = originalWindow
})

describe('TUI host token trust (SEC-031)', () => {
  it('refuses a fake listener on the port when the token-gated endpoint fails', async () => {
    ;(globalThis as { window?: unknown }).window = {
      __TAURI_INTERNALS__: {},
      location: { href: 'http://tauri.localhost/' },
    }
    let authenticated = true
    const seenHeaders: Array<string | null> = []
    const fetchMock: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const headers = new Headers(init?.headers)
      seenHeaders.push(headers.get('X-WAW-Token'))
      if (url.endsWith('/health')) {
        return new Response(JSON.stringify({ ok: true, protocol: 1 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (url.includes('/state?key=waw-host-probe')) {
        if (!authenticated || headers.get('X-WAW-Token') !== 'host-secret') {
          return new Response(JSON.stringify({ ok: false }), {
            status: 403,
            headers: { 'content-type': 'application/json' },
          })
        }
        return new Response(JSON.stringify({ ok: true, key: 'waw-host-probe', value: null }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response('unexpected', { status: 404 })
    }
    globalThis.fetch = fetchMock

    await configureTuiHost()
    expect(getTuiHostBase()).toBe('http://127.0.0.1:5191')
    expect(getTuiHostToken()).toBe('host-secret')

    // The real host accepts the header and answers the authenticated probe.
    expect(await probeTuiHost()).toBe(true)
    expect(seenHeaders).toContain('host-secret')

    // A port squatter that only mimics /health is rejected.
    authenticated = false
    expect(await probeTuiHost()).toBe(false)
    expect(seenHeaders.filter((value) => value === null).length).toBe(0)
  })
})
