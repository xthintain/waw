// Cross-language parity for `web::fetch` without touching the network: a fake
// `curl` on PATH prints the body/status the TS and Rust handlers must parse.
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { CallToolResult, ToolContext } from '../src/agent/types.js'
import { ToolRegistry } from '../src/agent/tool-registry.js'
import { registerDesktopWebTools } from '../src/agent/tools/desktop/web.js'
import { WawTools, resolveWawToolsBinary } from '../src/host/native-tools/waw-tools.js'

const binary = resolveWawToolsBinary()
const root = mkdtempSync(join(tmpdir(), 'waw-web-parity-'))
const binDir = join(root, 'bin')
const originalPath = process.env.PATH
const originalSearxng = process.env.SEARXNG_URL
const originalNoProxy = process.env.NO_PROXY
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

const ctx: ToolContext = {
  requestId: 'web-parity',
  signal: new AbortController().signal,
  workspaceRoot: root,
}

function tsRegistry(): ToolRegistry {
  const registry = new ToolRegistry()
  registerDesktopWebTools(registry, root)
  return registry
}

async function tsCallNamed(
  name: string,
  args: Record<string, unknown>,
  signal: AbortSignal = ctx.signal,
): Promise<CallToolResult> {
  const handler = tsRegistry().get(name)?.handler
  if (!handler) throw new Error(`missing ${name}`)
  return handler(args, { ...ctx, signal })
}

async function tsCall(
  args: Record<string, unknown>,
  signal: AbortSignal = ctx.signal,
): Promise<CallToolResult> {
  return tsCallNamed('web::fetch', args, signal)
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

async function expectParity(args: Record<string, unknown>, signal?: AbortSignal): Promise<void> {
  const [ts, rust] = await Promise.all([tsCall(args, signal), rustCall(args, signal)])
  expect(rust).toEqual(ts)
}

describe.skipIf(!binary)('web::fetch parity', () => {
  it('returns status and a truncated body', async () => {
    fakeCurl('curl', '#!/bin/sh\nprintf "hello body\\n"\nprintf "\\n__HTTP_STATUS__:200"\n')
    restartClient()
    await expectParity({ url: 'https://example.com/a?b=c' })
    await expectParity({ url: 'https://example.com/a b' })
  })

  it('truncates to 2000 characters, not bytes', async () => {
    fakeCurl('curl', "#!/bin/sh\nyes '中' | head -c 12000\nprintf '\\n__HTTP_STATUS__:200'\n")
    restartClient()
    await expectParity({ url: 'https://example.com/cjk' })
  })

  it('reports a missing marker as status 0', async () => {
    fakeCurl('curl', '#!/bin/sh\nprintf "body only\\n"\n')
    restartClient()
    await expectParity({ url: 'https://example.com/no-status' })
  })

  it('reports a non-zero curl with its stderr', async () => {
    fakeCurl('curl', '#!/bin/sh\necho out\necho err >&2\nexit 7\n')
    restartClient()
    await expectParity({ url: 'https://example.com/fail' })
  })

  it('requires a url', async () => {
    await expectParity({})
  })

  it('turns an abort into the same timeout result', async () => {
    fakeCurl('curl', '#!/bin/sh\nsleep 5\necho late\n')
    restartClient()
    const controller = new AbortController()
    const result = expectParity({ url: 'https://example.com/slow' }, controller.signal)
    setTimeout(() => controller.abort(), 150)
    await result
  })
})

describe.skipIf(!binary)('web::search parity', () => {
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

  async function expectSearchParity(
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<void> {
    const [ts, rust] = await Promise.all([
      tsCallNamed('web::search', args, signal),
      rustCallNamed('web::search', args, signal),
    ])
    expect(rust).toEqual(ts)
  }

  it('returns the same shaped hits and content cap', async () => {
    await expectSearchParity({ query: 'hello world', limit: 2, language: 'zh' })
  })

  it('returns the no-results notice', async () => {
    await expectSearchParity({ query: 'none' })
  })

  it('reports a non-2xx SearXNG response', async () => {
    await expectSearchParity({ query: 'status500' })
  })

  it('requires a query', async () => {
    await expectSearchParity({})
  })

  it('turns an abort into the same fetch error', async () => {
    const controller = new AbortController()
    const result = expectSearchParity({ query: 'slow' }, controller.signal)
    setTimeout(() => controller.abort(), 150)
    await result
  })
})
