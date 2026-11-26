import assert from 'node:assert/strict'
import { createServer, type AddressInfo, type Server } from 'node:net'
import { describe, it } from 'node:test'
import { isPortFree, PROBE_HOST } from '../src/ports.js'

function listen(server: Server, host: string, port = 0): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => resolve((server.address() as AddressInfo).port))
  })
}

function close(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve())
  })
}

describe('isPortFree', () => {
  it('probes 0.0.0.0, the address the runtime actually listens on', () => {
    assert.equal(PROBE_HOST, '0.0.0.0')
  })

  it('reports a wildcard-bound port as busy', async () => {
    const blocker = createServer()
    const port = await listen(blocker, '0.0.0.0')
    try {
      // A loopback-only probe misses wildcard listeners on Windows and says
      // "free", then the actual 0.0.0.0 listen fails.
      assert.equal(await isPortFree(port), false)
    } finally {
      await close(blocker)
    }
  })

  it('reports an unused port as free', async () => {
    const probe = createServer()
    const port = await listen(probe, '0.0.0.0')
    await close(probe)
    assert.equal(await isPortFree(port), true)
  })
})
