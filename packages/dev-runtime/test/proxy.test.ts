import assert from 'node:assert/strict'
import { createServer, type AddressInfo, type Server } from 'node:net'
import { describe, it } from 'node:test'
import { startEntryProxy } from '../src/proxy.js'

function listen(server: Server, port = 0): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '0.0.0.0', () => resolve((server.address() as AddressInfo).port))
  })
}

function close(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve())
  })
}

describe('startEntryProxy', () => {
  it('reports EADDRINUSE instead of crashing the process', async () => {
    const blocker = createServer()
    const entryPort = await listen(blocker)
    let reported: NodeJS.ErrnoException | undefined
    const proxy = startEntryProxy({
      entryPort,
      gatewayPort: 1,
      agentPort: 1,
      webPort: 1,
      onError: (err) => {
        reported = err
      },
    })
    try {
      await new Promise<void>((resolve) => proxy.server.once('error', () => resolve()))
      assert.equal(reported?.code, 'EADDRINUSE')
      assert.match(reported?.message ?? '', /already in use/)
    } finally {
      await proxy.close()
      await close(blocker)
    }
  })
})
