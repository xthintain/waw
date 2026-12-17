import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  PROBE_MAX_BODY_BYTES,
  probeProviderHealth,
  probeRemoteModels,
  validateProbeBaseUrl,
} from '../src/probe'

const servers: Server[] = []

function track(server: Server): Server {
  servers.push(server)
  return server
}

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  return (server.address() as AddressInfo).port
}

async function closeAll(): Promise<void> {
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

afterEach(async () => {
  vi.unstubAllGlobals()
  await closeAll()
})

describe('validateProbeBaseUrl', () => {
  it('allows http(s) including loopback and LAN model gateways', () => {
    expect(validateProbeBaseUrl('http://127.0.0.1:3425/v1')).toBeNull()
    expect(validateProbeBaseUrl('http://192.168.1.20:8000/v1')).toBeNull()
    expect(validateProbeBaseUrl('https://api.openai.com/v1')).toBeNull()
  })

  it('rejects non-http schemes, cloud metadata host and malformed urls', () => {
    expect(validateProbeBaseUrl('file:///etc/passwd')).toMatch(/unsupported/)
    expect(validateProbeBaseUrl('ftp://example.com/v1')).toMatch(/unsupported/)
    expect(validateProbeBaseUrl('http://169.254.169.254/latest/meta-data')).toMatch(/metadata/)
    expect(validateProbeBaseUrl('not a url')).toMatch(/invalid/)
    expect(validateProbeBaseUrl('')).toMatch(/required/)
  })

  it('rejects invalid baseUrls before issuing any fetch', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const models = await probeRemoteModels({ baseUrl: 'http://169.254.169.254' })
    expect(models.ok).toBe(false)
    expect(models.error).toMatch(/metadata/)
    const health = await probeProviderHealth({ baseUrl: 'file:///etc/passwd' })
    expect(health.ok).toBe(false)
    expect(health.status).toBe('unreachable')
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

describe('probe body bounds', () => {
  it('applies the timeout to body reading, not only response headers', async () => {
    const server = track(
      createServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.write('{"data":[')
        // Never end: a headers-only timeout would hang until the test ends.
      }),
    )
    const port = await listen(server)
    const started = Date.now()
    const result = await probeRemoteModels({
      baseUrl: `http://127.0.0.1:${port}`,
      timeoutMs: 150,
    })
    expect(result.ok).toBe(false)
    expect(Date.now() - started).toBeLessThan(3000)
  })

  it('caps the response body so an endless oversized body resolves quickly', async () => {
    const payload = `{"data":[{"id":"${'a'.repeat(PROBE_MAX_BODY_BYTES + 1024)}"}]}`
    const server = track(
      createServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.write(payload)
        // Never end: without the byte cap the probe would wait for timeoutMs.
      }),
    )
    const port = await listen(server)
    const started = Date.now()
    const result = await probeRemoteModels({
      baseUrl: `http://127.0.0.1:${port}`,
      timeoutMs: 5000,
    })
    expect(result.ok).toBe(false)
    expect(Date.now() - started).toBeLessThan(2000)
  })
})
