import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { attachSpaStatic } from '../src/shared/serve-web'

// 跨盘逃逸只可能在某盘符与临时目录不同的机器上构造；单盘机器跳过该用例。
const CROSS_DRIVE_TARGET = (() => {
  if (process.platform !== 'win32') return null
  const target = join(process.cwd(), 'package.json')
  const tempDrive = tmpdir().slice(0, 2).toLowerCase()
  return target.slice(0, 2).toLowerCase() !== tempDrive && existsSync(target) ? target : null
})()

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

  it('根内正常静态文件仍会发送', () => {
    const dist = makeDist()
    mkdirSync(join(dist, 'assets'), { recursive: true })
    writeFileSync(join(dist, 'assets', 'app.js'), 'console.log(1)')
    const { handler } = attach(dist)
    const reply = { header: vi.fn(), send: vi.fn() }
    const done = vi.fn()
    handler({ method: 'GET', url: '/assets/app.js' }, reply, done)
    expect(reply.send).toHaveBeenCalledOnce()
    expect(done).not.toHaveBeenCalled()
  })

  it('拒绝盘符绝对路径（/C:/Windows/win.ini）', () => {
    const { handler } = attach(makeDist())
    const reply = { header: vi.fn(), send: vi.fn() }
    const done = vi.fn()
    handler({ method: 'GET', url: '/C:/Windows/win.ini' }, reply, done)
    expect(reply.send).not.toHaveBeenCalled()
    expect(done).toHaveBeenCalledOnce()
  })

  it('拒绝 UNC 路径（//server/share/x 与编码后的 \\\\server\\share\\x）', () => {
    const { handler } = attach(makeDist())
    for (const url of ['//server/share/secret.js', '/%5C%5Cserver%5Cshare%5Csecret.js']) {
      const reply = { header: vi.fn(), send: vi.fn() }
      const done = vi.fn()
      handler({ method: 'GET', url }, reply, done)
      expect(reply.send, url).not.toHaveBeenCalled()
      expect(done, url).toHaveBeenCalledOnce()
    }
  })

  it('拒绝 %2e%2e%2f 编码穿越，不命中根外文件', () => {
    const dist = makeDist()
    const outside = join(dirname(dist), `waw-outside-${Math.random().toString(36).slice(2)}.txt`)
    writeFileSync(outside, 'secret')
    try {
      const { handler } = attach(dist)
      const reply = { header: vi.fn(), send: vi.fn() }
      const done = vi.fn()
      handler(
        {
          method: 'GET',
          url: `/%2e%2e%2f${encodeURIComponent(outside.split(/[\\/]/).pop() ?? '')}`,
        },
        reply,
        done,
      )
      expect(reply.send).not.toHaveBeenCalled()
      expect(done).toHaveBeenCalledOnce()
    } finally {
      rmSync(outside, { force: true })
    }
  })

  it.skipIf(process.platform !== 'win32' || CROSS_DRIVE_TARGET === null)(
    'win32：跨盘盘符 URL 不能读出根外真实文件（relative 返回绝对路径的逃逸）',
    () => {
      const target = CROSS_DRIVE_TARGET
      if (target === null) return
      const { handler } = attach(makeDist())
      const reply = { header: vi.fn(), send: vi.fn() }
      const done = vi.fn()
      // '/D:/…'：rel 以盘符开头，旧实现在跨盘时 relative() 返回绝对路径（不含 ..）→ 放行
      handler({ method: 'GET', url: `/${target.replaceAll('\\', '/')}` }, reply, done)
      expect(reply.send).not.toHaveBeenCalled()
      expect(done).toHaveBeenCalledOnce()
    },
  )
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
  const dir = mkdtempSync(join(tmpdir(), 'waw-spa-'))
  writeFileSync(join(dir, 'index.html'), '<html></html>')
  return dir
}
