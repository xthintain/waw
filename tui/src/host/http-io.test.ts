import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import {
  BodyTooLargeError,
  applyCors,
  configuredHostToken,
  hostTokenEquals,
  isAllowedHost,
  isAllowedOrigin,
  isCrossSiteRequest,
  isHostTokenAuthorized,
  isNonLoopbackBind,
  parseHostHeader,
  readJson,
} from './http-io.js'

function request(body: string, origin?: string): IncomingMessage {
  const req = Readable.from([Buffer.from(body)]) as unknown as IncomingMessage & {
    headers: Record<string, string | undefined>
  }
  req.headers = { origin, 'content-length': String(Buffer.byteLength(body)) }
  return req
}

function headerRequest(headers: Record<string, string>): IncomingMessage {
  const req = Readable.from([]) as unknown as IncomingMessage & {
    headers: Record<string, string | undefined>
  }
  req.headers = headers
  return req
}

describe('isAllowedHost', () => {
  it('admits loopback names with or without a port', () => {
    expect(isAllowedHost('127.0.0.1')).toBe(true)
    expect(isAllowedHost('127.0.0.1:5191')).toBe(true)
    expect(isAllowedHost('localhost:5191')).toBe(true)
    expect(isAllowedHost('[::1]:5191')).toBe(true)
    expect(parseHostHeader('[::1]:5191')).toEqual({ hostname: '::1', port: 5191 })
  })

  it('refuses DNS-rebinding names, malformed hosts and missing headers', () => {
    expect(isAllowedHost(undefined)).toBe(false)
    expect(isAllowedHost('')).toBe(false)
    expect(isAllowedHost('evil.example')).toBe(false)
    expect(isAllowedHost('127.0.0.1.evil.example:5191')).toBe(false)
    expect(isAllowedHost('evil@127.0.0.1')).toBe(false)
    expect(isAllowedHost('127.0.0.1:99999')).toBe(false)
    expect(isAllowedHost('127.0.0.1:5191 ')).toBe(false)
  })

  it('admits the explicitly configured non-loopback bind address', () => {
    expect(isAllowedHost('192.168.1.20:5191', { bind: '192.168.1.20' })).toBe(true)
    expect(isAllowedHost('192.168.1.21:5191', { bind: '192.168.1.20' })).toBe(false)
  })
})

describe('isAllowedOrigin', () => {
  const previous = process.env.WAW_TUI_ALLOWED_ORIGINS
  const previousNew = process.env.WAW_ALLOWED_ORIGINS
  afterEach(() => {
    if (previous === undefined) delete process.env.WAW_TUI_ALLOWED_ORIGINS
    else process.env.WAW_TUI_ALLOWED_ORIGINS = previous
    if (previousNew === undefined) delete process.env.WAW_ALLOWED_ORIGINS
    else process.env.WAW_ALLOWED_ORIGINS = previousNew
  })

  it('admits the desktop webview and the dev server, and non-browser clients', () => {
    expect(isAllowedOrigin(undefined)).toBe(true)
    expect(isAllowedOrigin('tauri://localhost')).toBe(true)
    expect(isAllowedOrigin('http://tauri.localhost')).toBe(true)
    expect(isAllowedOrigin('https://tauri.localhost')).toBe(true)
    expect(isAllowedOrigin('http://127.0.0.1:5190')).toBe(true)
    expect(isAllowedOrigin('http://localhost:5190')).toBe(true)
  })

  it('admits the host’s own origin, but not an arbitrary localhost port', () => {
    expect(isAllowedOrigin('http://127.0.0.1:5191')).toBe(true)
    expect(isAllowedOrigin('http://localhost:5191')).toBe(true)
    expect(isAllowedOrigin('http://127.0.0.1:5192', { port: 5192 })).toBe(true)
    expect(isAllowedOrigin('http://127.0.0.1:5290')).toBe(false)
    expect(isAllowedOrigin('http://localhost:4173')).toBe(false)
    expect(isAllowedOrigin('http://[::1]:5190')).toBe(false)
  })

  it('refuses an arbitrary page', () => {
    expect(isAllowedOrigin('https://evil.example')).toBe(false)
    // A lookalike port on another host is not the desktop.
    expect(isAllowedOrigin('http://192.168.1.5:5190')).toBe(false)
    expect(isAllowedOrigin('http://localhost.evil.example:5190')).toBe(false)
    expect(isAllowedOrigin('null')).toBe(false)
  })

  it('accepts additional origins from the environment', () => {
    process.env.WAW_ALLOWED_ORIGINS = 'http://dev.example:4173'
    expect(isAllowedOrigin('http://dev.example:4173')).toBe(true)
    expect(isAllowedOrigin('http://dev.example:4174')).toBe(false)
  })

  it('accepts the legacy environment variable too', () => {
    process.env.WAW_TUI_ALLOWED_ORIGINS = 'http://legacy.example:4173'
    expect(isAllowedOrigin('http://legacy.example:4173')).toBe(true)
  })
})

describe('CORS and cross-site requests', () => {
  type FakeResponse = {
    headers: Map<string, string>
    setHeader: (name: string, value: string) => void
    getHeader: (name: string) => string | undefined
  }
  function fakeRes(): FakeResponse {
    return {
      headers: new Map<string, string>(),
      setHeader(name, value) {
        this.headers.set(name.toLowerCase(), value)
      },
      getHeader(name) {
        return this.headers.get(name.toLowerCase())
      },
    }
  }

  it('echoes an allowed origin exactly', () => {
    const res = fakeRes()
    applyCors(headerRequest({ origin: 'tauri://localhost' }), res as unknown as ServerResponse)
    expect(res.headers.get('access-control-allow-origin')).toBe('tauri://localhost')
    expect(res.headers.get('vary')).toBe('Origin')
  })

  it('never reflects a disallowed origin', () => {
    const res = fakeRes()
    applyCors(headerRequest({ origin: 'http://127.0.0.1:9999' }), res as unknown as ServerResponse)
    expect(res.headers.get('access-control-allow-origin')).toBeUndefined()
    expect(res.headers.get('access-control-allow-origin')).not.toBe('*')
    expect(res.headers.get('vary')).toBe('Origin')
  })

  it('detects Sec-Fetch-Site: cross-site while admitting explicitly whitelisted desktop origins', () => {
    // Missing Origin or foreign Origin with cross-site must still be rejected.
    expect(isCrossSiteRequest(headerRequest({ 'sec-fetch-site': 'cross-site' }))).toBe(true)
    expect(
      isCrossSiteRequest(
        headerRequest({ 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' }),
      ),
    ).toBe(true)
    expect(
      isCrossSiteRequest(
        headerRequest({ 'sec-fetch-site': 'cross-site', origin: 'http://127.0.0.1:9999' }),
      ),
    ).toBe(true)
    // Tauri webviews (`http(s)://tauri.localhost`, `tauri://localhost`) and dev
    // `localhost:5190` are cross-site relative to `127.0.0.1:5191` in Chromium.
    expect(
      isCrossSiteRequest(
        headerRequest({ 'sec-fetch-site': 'cross-site', origin: 'http://tauri.localhost' }),
      ),
    ).toBe(false)
    expect(
      isCrossSiteRequest(
        headerRequest({ 'sec-fetch-site': 'cross-site', origin: 'https://tauri.localhost' }),
      ),
    ).toBe(false)
    expect(
      isCrossSiteRequest(
        headerRequest({ 'sec-fetch-site': 'cross-site', origin: 'tauri://localhost' }),
      ),
    ).toBe(false)
    expect(
      isCrossSiteRequest(
        headerRequest({ 'sec-fetch-site': 'cross-site', origin: 'http://localhost:5190' }),
      ),
    ).toBe(false)
    expect(isCrossSiteRequest(headerRequest({ 'sec-fetch-site': 'same-origin' }))).toBe(false)
    expect(isCrossSiteRequest(headerRequest({ 'sec-fetch-site': 'none' }))).toBe(false)
  })
})

describe('host token and non-loopback bind', () => {
  const previous = process.env.WAW_HOST_TOKEN
  afterEach(() => {
    if (previous === undefined) delete process.env.WAW_HOST_TOKEN
    else process.env.WAW_HOST_TOKEN = previous
  })

  it('compares tokens constantly and reads the header/query forms', () => {
    expect(hostTokenEquals('secret', 'secret')).toBe(true)
    expect(hostTokenEquals('secret', 'secreT')).toBe(false)
    const url = new URL('http://127.0.0.1:5191/events?token=secret')
    expect(
      isHostTokenAuthorized(headerRequest({ authorization: 'Bearer secret' }), url, 'secret'),
    ).toBe(true)
    expect(isHostTokenAuthorized(headerRequest({ 'x-waw-token': 'secret' }), url, 'secret')).toBe(
      true,
    )
    expect(isHostTokenAuthorized(headerRequest({}), url, 'secret')).toBe(true)
    // Query tokens are only accepted for the SSE stream.
    const other = new URL('http://127.0.0.1:5191/run?token=secret')
    expect(isHostTokenAuthorized(headerRequest({}), other, 'secret')).toBe(false)
    expect(isHostTokenAuthorized(headerRequest({ 'x-waw-token': 'wrong' }), url, 'secret')).toBe(
      false,
    )
    process.env.WAW_HOST_TOKEN = 'secret'
    expect(configuredHostToken()).toBe('secret')
  })

  it('detects a widened bind address', () => {
    expect(isNonLoopbackBind('0.0.0.0')).toBe(true)
    expect(isNonLoopbackBind('192.168.1.20')).toBe(true)
    expect(isNonLoopbackBind('::')).toBe(true)
    expect(isNonLoopbackBind('127.0.0.1')).toBe(false)
    expect(isNonLoopbackBind('localhost')).toBe(false)
    expect(isNonLoopbackBind('[::1]')).toBe(false)
    expect(isNonLoopbackBind('')).toBe(false)
  })
})

describe('readJson', () => {
  it('parses an object body', async () => {
    await expect(readJson(request('{"a":1}'), 1024)).resolves.toEqual({ a: 1 })
  })

  it('treats an empty body as {}', async () => {
    await expect(readJson(request(''), 1024)).resolves.toEqual({})
  })

  it('refuses a body over the limit while it is still streaming', async () => {
    await expect(readJson(request('{"a":"xxxxxxxxxx"}'), 4)).rejects.toBeInstanceOf(
      BodyTooLargeError,
    )
  })
})
