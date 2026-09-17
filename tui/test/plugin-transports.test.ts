/**
 * Transport selection — which wire a plugin server speaks.
 *
 * Three are supported and they are NOT interchangeable: a stdio server is a
 * child process the hub owns and must reap; an http/sse server is somebody
 * else's process that can simply vanish. Choosing the wrong one is the most
 * common way a plugin "does not work", so the mapping from a stored
 * declaration to a transport is decided once, here, and tested.
 *
 * The SDK's transport classes are injected rather than constructed directly so
 * the mapping is testable without spawning anything.
 */
import { describe, expect, it, vi } from 'vitest'
import { buildTransport, resolveTransportKind } from '../src/plugin-hub/transports.js'
import type { PluginServer } from '../src/plugin-hub/types.js'

const stdioSrv = (over: Partial<PluginServer> = {}): PluginServer => ({
  id: 'a',
  name: 'a',
  transport: 'stdio',
  command: 'node',
  args: ['server.js'],
  origin: 'config',
  ...over,
})

describe('resolveTransportKind — declared, then inferred from what is present', () => {
  it('honours a declared stdio transport', () => {
    expect(resolveTransportKind(stdioSrv())).toBe('stdio')
  })

  it('honours a declared http transport', () => {
    expect(resolveTransportKind(stdioSrv({ transport: 'http', url: 'http://x/mcp' }))).toBe('http')
  })

  it('honours a declared sse transport', () => {
    expect(resolveTransportKind(stdioSrv({ transport: 'sse', url: 'http://x/sse' }))).toBe('sse')
  })

  it('infers sse from an /sse url when the declaration says http', () => {
    // Gateways commonly serve the older transport at /sse; trusting the label
    // over the URL there is how a working server reads as unreachable.
    expect(resolveTransportKind(stdioSrv({ transport: 'http', url: 'http://x/sse' }))).toBe('sse')
  })

  it('keeps http for a non-/sse url', () => {
    expect(resolveTransportKind(stdioSrv({ transport: 'http', url: 'http://x/mcp' }))).toBe('http')
  })

  it('returns null when the server lacks what its transport needs', () => {
    expect(resolveTransportKind(stdioSrv({ command: undefined }))).toBeNull()
    expect(resolveTransportKind(stdioSrv({ transport: 'http', url: undefined }))).toBeNull()
  })
})

describe('buildTransport — one instance per declaration', () => {
  it('builds a stdio transport carrying command, args and env', () => {
    const Stdio = vi.fn(function (this: unknown, cfg: unknown) {
      return { kind: 'stdio', cfg }
    })
    const t = buildTransport(stdioSrv({ env: { A: '1' } }), {
      stdio: Stdio as never,
      http: vi.fn() as never,
      sse: vi.fn() as never,
    }) as unknown as { kind: string; cfg: Record<string, unknown> }
    expect(t.kind).toBe('stdio')
    expect(t.cfg).toMatchObject({ command: 'node', args: ['server.js'], env: { A: '1' } })
  })

  it('builds an http transport from the url', () => {
    const Http = vi.fn(function (this: unknown, url: string) {
      return { kind: 'http', url }
    })
    const t = buildTransport(stdioSrv({ transport: 'http', url: 'http://x/mcp' }), {
      stdio: vi.fn() as never,
      http: Http as never,
      sse: vi.fn() as never,
    }) as unknown as { kind: string; url: string }
    expect(t).toMatchObject({ kind: 'http', url: 'http://x/mcp' })
  })

  it('builds an sse transport from the url', () => {
    const Sse = vi.fn(function (this: unknown, url: string) {
      return { kind: 'sse', url }
    })
    const t = buildTransport(stdioSrv({ transport: 'sse', url: 'http://x/sse' }), {
      stdio: vi.fn() as never,
      http: vi.fn() as never,
      sse: Sse as never,
    }) as unknown as { kind: string }
    expect(t.kind).toBe('sse')
  })

  it('throws a named error when the declaration cannot be started', () => {
    // Better a clear message at build time than a transport that fails later
    // with something the user cannot act on.
    expect(() =>
      buildTransport(stdioSrv({ command: undefined }), {
        stdio: vi.fn() as never,
        http: vi.fn() as never,
        sse: vi.fn() as never,
      }),
    ).toThrow(/cannot start plugin "a"/)
  })

  it('passes only the declared env, never the whole process env', () => {
    // Leaking the parent environment into a third-party server would hand it
    // every credential this process holds.
    const Stdio = vi.fn(function (this: unknown, cfg: unknown) {
      return { cfg }
    })
    buildTransport(stdioSrv({ env: { ONLY: 'this' } }), {
      stdio: Stdio as never,
      http: vi.fn() as never,
      sse: vi.fn() as never,
    })
    const cfg = (Stdio.mock.calls[0] as unknown[])[0] as Record<string, unknown>
    expect(cfg.env).toEqual({ ONLY: 'this' })
    expect(cfg.env).not.toHaveProperty('PATH')
  })
})
