import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { attachSpaStatic } from '../src/shared/serve-web'

describe('attachSpaStatic', () => {
  it('/health 调用 done 且不写静态响应', () => {
    const { handler } = attach(makeDist())
    const reply = { header: vi.fn(), send: vi.fn() }
    const done = vi.fn()
    handler({ method: 'GET', url: '/health' }, reply, done)
    expect(done).toHaveBeenCalledOnce()
    expect(reply.send).not.toHaveBeenCalled()
  })

  it('/api 调用 done', () => {
    const { handler } = attach(makeDist())
    const done = vi.fn()
    handler({ method: 'GET', url: '/api/auth/me' }, { header: vi.fn(), send: vi.fn() }, done)
    expect(done).toHaveBeenCalledOnce()
  })

  it('GET / 发送 index.html 且不调用 done', () => {
    const { handler } = attach(makeDist())
    const reply = { header: vi.fn(), send: vi.fn() }
    const done = vi.fn()
    const result = handler({ method: 'GET', url: '/' }, reply, done)
    expect(done).not.toHaveBeenCalled()
    expect(reply.send).toHaveBeenCalledOnce()
    expect(reply.send.mock.calls[0]?.[0]).toBeInstanceOf(Readable)
    expect(result).toBe(reply)
  })
})

function attach(webDist: string): {
  handler: (
    req: { method: string; url: string },
    reply: { header: ReturnType<typeof vi.fn>; send: ReturnType<typeof vi.fn> },
    done: () => void,
  ) => unknown
} {
  let handler: (
    req: { method: string; url: string },
    reply: { header: ReturnType<typeof vi.fn>; send: ReturnType<typeof vi.fn> },
    done: () => void,
  ) => unknown
  attachSpaStatic(
    {
      addHook: (_name, fn) => {
        handler = fn
      },
    },
    webDist,
  )
  return { handler: handler! }
}

function makeDist(): string {
  const dir = join(tmpdir(), `waw-spa-${Date.now()}`)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'index.html'), '<html></html>')
  return dir
}
