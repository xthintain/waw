import assert from 'node:assert/strict'
import { createServer, type AddressInfo, type Server } from 'node:net'
import { describe, it } from 'node:test'
import { startEntryProxy, resolveEntryProxyHost } from '../src/proxy.js'

function listen(server: Server, port = 0): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    // 入口反代默认绑 127.0.0.1：占位监听必须同地址，Windows 上 0.0.0.0 占用
    // 不会阻止再绑定 127.0.0.1 同端口。
    server.listen(port, '127.0.0.1', () => resolve((server.address() as AddressInfo).port))
  })
}

function close(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve())
  })
}

describe('startEntryProxy', () => {
  it('defaults to loopback and only widens on explicit bind config', async () => {
    assert.equal(resolveEntryProxyHost({}), '127.0.0.1')
    assert.equal(resolveEntryProxyHost({ WAW_DEV_BIND: '0.0.0.0' }), '0.0.0.0')
    assert.equal(resolveEntryProxyHost({ HOST: '0.0.0.0' }), '0.0.0.0')

    const prevBind = process.env.WAW_DEV_BIND
    const prevHost = process.env.HOST
    delete process.env.WAW_DEV_BIND
    delete process.env.HOST
    const proxy = startEntryProxy({ entryPort: 0, gatewayPort: 1, agentPort: 1, webPort: 1 })
    try {
      if (!proxy.server.listening) {
        await new Promise<void>((resolve, reject) => {
          proxy.server.once('listening', () => resolve())
          proxy.server.once('error', reject)
        })
      }
      const addr = proxy.server.address() as AddressInfo
      assert.equal(addr.address, '127.0.0.1')
    } finally {
      await proxy.close()
      if (prevBind === undefined) delete process.env.WAW_DEV_BIND
      else process.env.WAW_DEV_BIND = prevBind
      if (prevHost === undefined) delete process.env.HOST
      else process.env.HOST = prevHost
    }
  })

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
