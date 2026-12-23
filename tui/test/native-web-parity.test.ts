// Rust contract and regression tests for `web::fetch` and `web::search`,
// including all SSRF validation cases migrated from the removed `web-url.test.ts`.
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { CallToolResult } from '../src/agent/types.js'
import { WawTools, resolveWawToolsBinary } from '../src/host/native-tools/waw-tools.js'

const binary = resolveWawToolsBinary()
const root = mkdtempSync(join(tmpdir(), 'waw-web-parity-'))
const binDir = join(root, 'bin')
const originalPath = process.env.PATH
const originalSearxng = process.env.SEARXNG_URL
const originalNoProxy = process.env.NO_PROXY
const originalNoProxyLower = process.env.no_proxy
const originalAllowPrivate = process.env.WAW_ALLOW_PRIVATE_FETCH
mkdirSync(binDir, { recursive: true })
let client = binary ? new WawTools(binary) : null
let server: Server | null = null

afterAll(() => {
  client?.close()
  ;(server as Server | null)?.close()
  if (originalPath == null) delete process.env.PATH
  else process.env.PATH = originalPath
  if (originalSearxng == null) delete process.env.SEARXNG_URL
  else process.env.SEARXNG_URL = originalSearxng
  if (originalNoProxy == null) delete process.env.NO_PROXY
  else process.env.NO_PROXY = originalNoProxy
  if (originalNoProxyLower == null) delete process.env.no_proxy
  else process.env.no_proxy = originalNoProxyLower
  if (originalAllowPrivate == null) delete process.env.WAW_ALLOW_PRIVATE_FETCH
  else process.env.WAW_ALLOW_PRIVATE_FETCH = originalAllowPrivate
  rmSync(root, { recursive: true, force: true })
})

function fakeCurl(name: string, body: string): void {
  const path = join(binDir, name)
  writeFileSync(path, body, 'utf8')
  chmodSync(path, 0o755)
  process.env.PATH = `${binDir}${delimiter}${originalPath ?? ''}`
}

function restartClient(): void {
  client?.close()
  client = binary ? new WawTools(binary) : null
}

async function rustCallNamed(
  name: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<CallToolResult> {
  if (!client) throw new Error('waw-tools binary not built')
  return client.call(name, args, { workspaceRoot: root, signal })
}

async function rustCall(
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<CallToolResult> {
  return rustCallNamed('web::fetch', args, signal)
}

function textOf(result: CallToolResult): string {
  const block = result.content[0]
  if (!block || block.type !== 'text') throw new Error('expected text content block')
  return block.text
}

describe.skipIf(!binary)('Rust web::fetch contract & SSRF gates', () => {
  // `fakeCurl` shadows bare `curl` on PATH. Windows invokes `curl.exe`
  // explicitly, which PATH cannot shadow, so those cases would hit the network.
  const canShadowCurl = process.platform !== 'win32'

  it.runIf(canShadowCurl)('returns status and body for public URLs', async () => {
    fakeCurl('curl', '#!/bin/sh\nprintf "hello body\\n"\nprintf "\\n__HTTP_STATUS__:200"\n')
    restartClient()
    const a = await rustCall({ url: 'https://example.com/a?b=c' })
    expect(a.isError).not.toBe(true)
    expect(textOf(a)).toBe('200\nhello body\n')

    const b = await rustCall({ url: '  https://example.com/a b  ' })
    expect(b.isError).not.toBe(true)
    expect(textOf(b)).toBe('200\nhello body\n')
  })

  it.runIf(canShadowCurl)('truncates to 2000 characters, not bytes', async () => {
    fakeCurl('curl', "#!/bin/sh\nyes '中' | head -c 12000\nprintf '\\n__HTTP_STATUS__:200'\n")
    restartClient()
    const res = await rustCall({ url: 'https://example.com/cjk' })
    expect(res.isError).not.toBe(true)
    const [status, ...rest] = textOf(res).split('\n')
    expect(status).toBe('200')
    expect(rest.join('\n').length).toBe(2000)
  })

  it.runIf(canShadowCurl)('reports a missing marker as status 0', async () => {
    fakeCurl('curl', '#!/bin/sh\nprintf "body only\\n"\n')
    restartClient()
    const res = await rustCall({ url: 'https://example.com/no-status' })
    expect(res.isError).not.toBe(true)
    expect(textOf(res)).toBe('0\nbody only\n')
  })

  it.runIf(canShadowCurl)('reports a non-zero curl with its stderr', async () => {
    fakeCurl('curl', '#!/bin/sh\necho out\necho err >&2\nexit 7\n')
    restartClient()
    const res = await rustCall({ url: 'https://example.com/fail' })
    expect(res.isError).toBe(true)
    expect(textOf(res)).toBe('fetch failed: err')
  })

  it('rejects missing, empty, dash-prefixed and malformed URLs', async () => {
    const missing = await rustCall({})
    expect(missing.isError).toBe(true)
    expect(textOf(missing)).toBe('url is required')

    const blank = await rustCall({ url: '   ' })
    expect(blank.isError).toBe(true)
    expect(textOf(blank)).toBe('url is required')

    for (const url of ['-o/tmp/x', '--config /tmp/cfg']) {
      const res = await rustCall({ url })
      expect(res.isError, url).toBe(true)
      expect(textOf(res), url).toBe("fetch rejected: URL must not start with '-'")
    }

    for (const url of ['not a url', 'http://example.com/\nfoo']) {
      const res = await rustCall({ url })
      expect(res.isError, url).toBe(true)
      expect(textOf(res), url).toBe('fetch rejected: invalid URL')
    }
  })

  it('allows only http and https schemes', async () => {
    for (const url of [
      'file:///etc/passwd',
      'ftp://example.com/a',
      'gopher://example.com/',
      'data:text/plain,hi',
    ]) {
      const res = await rustCall({ url })
      expect(res.isError, url).toBe(true)
      expect(textOf(res), url).toBe('fetch rejected: only http and https URLs are allowed')
    }
  })

  it.each([
    'http://localhost/',
    'http://localhost:8080/',
    'http://foo.localhost/',
    'http://127.0.0.1/',
    'http://127.1/',
    'http://2130706433/',
    'http://0x7f000001/',
    'http://0177.0.0.1/',
    'http://0x7f.1/',
    'http://0.0.0.0/',
    'http://10.0.0.1/',
    'http://172.16.0.1/',
    'http://172.31.255.255/',
    'http://192.168.1.1/',
    'http://169.254.169.254/latest/meta-data/',
    'http://100.64.0.1/',
    'http://[::1]/',
    'http://[::]/',
    'http://[fc00::1]/',
    'http://[fd12:3456::1]/',
    'http://[fe80::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:192.168.0.1]/',
    'http://metadata.google.internal/',
    'http://printer.local/',
    'http://api.internal/',
  ])('rejects loopback/private/metadata host %s before running curl', async (url) => {
    const res = await rustCall({ url })
    expect(res.isError, url).toBe(true)
    expect(textOf(res), url).toBe('fetch rejected: private or loopback host is not allowed')
  })

  it.runIf(canShadowCurl)('turns an abort into a timeout result', async () => {
    fakeCurl('curl', '#!/bin/sh\nsleep 5\necho late\n')
    restartClient()
    const controller = new AbortController()
    const pending = rustCall({ url: 'https://example.com/slow' }, controller.signal)
    setTimeout(() => controller.abort(), 150)
    const res = await pending
    expect(res.isError).toBe(true)
    expect(textOf(res)).toBe('fetch failed: timeout')
  })
})

describe.skipIf(!binary)('Rust web::fetch live loopback & WAW_ALLOW_PRIVATE_FETCH', () => {
  let fetchServer: Server | null = null
  let base = ''

  beforeAll(async () => {
    fetchServer = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (url.pathname === '/cjk') {
        res.setHeader('content-type', 'text/plain; charset=utf-8')
        res.end('中'.repeat(3000))
        return
      }
      if (url.pathname === '/err500') {
        res.statusCode = 500
        res.end('server boom')
        return
      }
      if (url.pathname === '/slow') {
        setTimeout(() => res.end('late'), 2500)
        return
      }
      res.setHeader('content-type', 'text/plain; charset=utf-8')
      res.end('hello loopback body')
    })
    await new Promise<void>((resolve) => fetchServer?.listen(0, '127.0.0.1', resolve))
    const address = fetchServer?.address() as AddressInfo
    base = `http://127.0.0.1:${address.port}`
    process.env.NO_PROXY = '127.0.0.1,localhost'
    process.env.no_proxy = '127.0.0.1,localhost'
    process.env.PATH = originalPath ?? ''
  })

  afterAll(() => {
    fetchServer?.close()
    if (originalAllowPrivate == null) delete process.env.WAW_ALLOW_PRIVATE_FETCH
    else process.env.WAW_ALLOW_PRIVATE_FETCH = originalAllowPrivate
  })

  it('rejects loopback when WAW_ALLOW_PRIVATE_FETCH is unset or 0', async () => {
    delete process.env.WAW_ALLOW_PRIVATE_FETCH
    restartClient()
    const unsetRes = await rustCall({ url: `${base}/ok` })
    expect(unsetRes.isError).toBe(true)
    expect(textOf(unsetRes)).toBe('fetch rejected: private or loopback host is not allowed')

    process.env.WAW_ALLOW_PRIVATE_FETCH = '0'
    restartClient()
    const zeroRes = await rustCall({ url: `${base}/ok` })
    expect(zeroRes.isError).toBe(true)
    expect(textOf(zeroRes)).toBe('fetch rejected: private or loopback host is not allowed')
  })

  it('allows loopback when WAW_ALLOW_PRIVATE_FETCH=1 while still rejecting unsafe schemes/options', async () => {
    process.env.WAW_ALLOW_PRIVATE_FETCH = '1'
    restartClient()

    const fileRes = await rustCall({ url: 'file:///etc/passwd' })
    expect(fileRes.isError).toBe(true)
    expect(textOf(fileRes)).toBe('fetch rejected: only http and https URLs are allowed')

    const dashRes = await rustCall({ url: '-o/tmp/x' })
    expect(dashRes.isError).toBe(true)
    expect(textOf(dashRes)).toBe("fetch rejected: URL must not start with '-'")

    const ok = await rustCall({ url: `${base}/ok?a=1&b=2` })
    expect(ok.isError).not.toBe(true)
    expect(textOf(ok)).toBe('200\nhello loopback body')

    const cjk = await rustCall({ url: `${base}/cjk` })
    expect(cjk.isError).not.toBe(true)
    expect(textOf(cjk)).toBe(`200\n${'中'.repeat(2000)}`)

    const err500 = await rustCall({ url: `${base}/err500` })
    expect(err500.isError).not.toBe(true)
    expect(textOf(err500)).toBe('500\nserver boom')

    const controller = new AbortController()
    const pending = rustCall({ url: `${base}/slow` }, controller.signal)
    setTimeout(() => controller.abort(), 150)
    const aborted = await pending
    expect(aborted.isError).toBe(true)
    expect(textOf(aborted)).toBe('fetch failed: timeout')
  })
})

describe.skipIf(!binary)('Rust web::search contract', () => {
  let base = ''

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const query = url.searchParams.get('q') ?? ''
      res.setHeader('content-type', 'application/json')
      if (query === 'status500') {
        res.statusCode = 500
        res.end('{"error":"boom"}')
        return
      }
      if (query === 'none') {
        res.end(JSON.stringify({ query, results: [] }))
        return
      }
      if (query === 'slow') {
        setTimeout(() => res.end(JSON.stringify({ query, results: [] })), 2000)
        return
      }
      res.end(
        JSON.stringify({
          query,
          results: [
            { title: 'One', url: 'https://one.example', content: 'x'.repeat(400) },
            { title: 'Two', url: 'https://two.example' },
            { title: '', url: 'https://skip.example' },
            { title: 'Three', url: 'https://three.example', content: '' },
          ],
        }),
      )
    })
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve))
    const address = server?.address() as AddressInfo
    base = `http://127.0.0.1:${address.port}`
    process.env.SEARXNG_URL = base
    process.env.NO_PROXY = '127.0.0.1,localhost'
    process.env.no_proxy = '127.0.0.1,localhost'
    process.env.PATH = originalPath ?? ''
    restartClient()
  })

  it('returns shaped hits and caps content at 300 characters', async () => {
    const res = await rustCallNamed('web::search', {
      query: 'hello world',
      limit: 2,
      language: 'zh',
    })
    expect(res.isError).not.toBe(true)
    expect(JSON.parse(textOf(res))).toEqual({
      query: 'hello world',
      count: 2,
      results: [
        { title: 'One', url: 'https://one.example', content: 'x'.repeat(300) },
        { title: 'Two', url: 'https://two.example' },
      ],
    })
  })

  it('returns the no-results notice', async () => {
    const res = await rustCallNamed('web::search', { query: 'none' })
    expect(res.isError).not.toBe(true)
    expect(JSON.parse(textOf(res))).toEqual({
      query: 'none',
      count: 0,
      notice: '无结果，可尝试换关键词或英文',
    })
  })

  it('reports a non-2xx SearXNG response', async () => {
    const res = await rustCallNamed('web::search', { query: 'status500' })
    expect(res.isError).toBe(true)
    const payload = JSON.parse(textOf(res)) as { error: string; hint: string }
    expect(payload.error).toContain('searxng http 500')
    expect(payload.hint).toContain('SEARXNG_URL')
  })

  it('requires a query', async () => {
    const res = await rustCallNamed('web::search', {})
    expect(res.isError).toBe(true)
    expect(JSON.parse(textOf(res))).toEqual({ error: 'query is required' })
  })

  it('turns an abort into an aborted fetch error', async () => {
    const controller = new AbortController()
    const pending = rustCallNamed('web::search', { query: 'slow' }, controller.signal)
    setTimeout(() => controller.abort(), 150)
    const res = await pending
    expect(res.isError).toBe(true)
    const payload = JSON.parse(textOf(res)) as { error: string }
    expect(payload.error).toContain('aborted')
  })
})
