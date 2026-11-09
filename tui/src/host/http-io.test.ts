import { Readable } from 'node:stream'
import type { IncomingMessage } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { BodyTooLargeError, isAllowedOrigin, readJson } from './http-io.js'

function request(body: string, origin?: string): IncomingMessage {
  const req = Readable.from([Buffer.from(body)]) as unknown as IncomingMessage & {
    headers: Record<string, string | undefined>
  }
  req.headers = { origin, 'content-length': String(Buffer.byteLength(body)) }
  return req
}

describe('isAllowedOrigin', () => {
  const previous = process.env.WAW_TUI_ALLOWED_ORIGINS
  afterEach(() => {
    if (previous === undefined) delete process.env.WAW_TUI_ALLOWED_ORIGINS
    else process.env.WAW_TUI_ALLOWED_ORIGINS = previous
  })

  it('admits the desktop webview and the dev server, and non-browser clients', () => {
    expect(isAllowedOrigin(undefined)).toBe(true)
    expect(isAllowedOrigin('tauri://localhost')).toBe(true)
    expect(isAllowedOrigin('http://tauri.localhost')).toBe(true)
    expect(isAllowedOrigin('http://127.0.0.1:5190')).toBe(true)
  })

  it('admits a loopback page on a moved dev port', () => {
    expect(isAllowedOrigin('http://127.0.0.1:5290')).toBe(true)
    expect(isAllowedOrigin('http://localhost:4173')).toBe(true)
    expect(isAllowedOrigin('http://[::1]:5190')).toBe(true)
  })

  it('refuses an arbitrary page', () => {
    expect(isAllowedOrigin('https://evil.example')).toBe(false)
    // A lookalike port on another host is not the desktop.
    expect(isAllowedOrigin('http://192.168.1.5:5190')).toBe(false)
    expect(isAllowedOrigin('http://localhost.evil.example:5190')).toBe(false)
  })

  it('accepts additional origins from the environment', () => {
    // Loopback is already allowed on any port; the override is for a real
    // hostname (a reverse proxy or a dev box reached by name).
    process.env.WAW_TUI_ALLOWED_ORIGINS = 'http://dev.example:4173'
    expect(isAllowedOrigin('http://dev.example:4173')).toBe(true)
    expect(isAllowedOrigin('http://dev.example:4174')).toBe(false)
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
