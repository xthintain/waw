/**
 * Smoke test: all three transports, over the REAL wire.
 *
 * Nothing here is stubbed at the protocol layer. The stdio case spawns an actual
 * child process and talks MCP over its pipes; the http and sse cases stand up an
 * actual HTTP server and talk MCP over actual sockets. That is deliberate — the
 * things that break in transport handling are spawn, handshake and framing, and
 * an in-process fake skips precisely those.
 *
 * What each case asserts is the same three things, because they are what "the
 * plugin works" means for a user: the tool is discovered, calling it returns what
 * the server said, and the gate still holds (a server's unloaded tool stays
 * uncallable even though the server itself is plainly alive).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { createServer, type Server as HttpServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { PluginHub } from '../src/plugin-hub/hub.js'
import { McpConnection } from '../src/plugin-hub/mcp-client.js'
import { buildTransport } from '../src/plugin-hub/transports.js'
import { sdkTransports } from '../src/plugin-hub/sdk-transports.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import type { PluginServer } from '../src/plugin-hub/types.js'

const HERE = dirname(fileURLToPath(import.meta.url))

/** The tools every smoke server offers. `secret_tool` is never loaded. */
const TOOLS = [
  {
    name: 'echo_text',
    description: 'Echo the given text back',
    inputSchema: { type: 'object' as const, properties: { text: { type: 'string' } } },
  },
  {
    name: 'secret_tool',
    description: 'Offered but never loaded by the smoke test',
    inputSchema: { type: 'object' as const, properties: {} },
  },
]

/** The protocol handler both HTTP servers share — real MCP request/response. */
function makeMcpServer(): Server {
  const server = new Server({ name: 'smoke', version: '1.0.0' }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }))
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    if (req.params.name === 'echo_text') {
      const text = (req.params.arguments as { text?: string })?.text ?? ''
      return { content: [{ type: 'text', text: `echo: ${text}` }] }
    }
    return { content: [{ type: 'text', text: 'should not have run' }] }
  })
  return server
}

/** The production hub, over the real SDK transports. */
function realHub(servers: PluginServer[]): PluginHub {
  return new PluginHub({
    servers,
    connect: (server) =>
      new McpConnection(server, {
        client: new Client({ name: 'waw-tui-smoke', version: '1.0.0' }),
        transport: buildTransport(server, sdkTransports),
        timeoutMs: 15_000,
      }),
  })
}

/** Everything a smoke case must prove, run identically per transport. */
async function assertWorking(hub: PluginHub, serverId: string) {
  const loaded = await hub.load(['echo_text'])
  expect(loaded.skipped, JSON.stringify(loaded.skipped)).toEqual([])
  expect(loaded.loaded.map((t) => t.name)).toEqual(['echo_text'])
  expect(hub.status().find((s) => s.id === serverId)?.state).toBe('active')

  const r = await hub.call('echo_text', { text: 'over the wire' })
  expect(r.isError).toBeFalsy()
  expect(r.content[0]!.text).toBe('echo: over the wire')

  // The server offers secret_tool, and it is plainly alive — but it was never
  // loaded, so the gate must still refuse it. This is the check that fails if
  // "connected" is ever mistaken for "admitted".
  await expect(hub.call('secret_tool', {})).rejects.toThrow(/not loaded/i)
}

let http: HttpServer | undefined
let hubs: PluginHub[] = []

afterEach(async () => {
  for (const h of hubs) await h.dispose()
  hubs = []
  if (http) {
    const closing = http
    http = undefined
    await new Promise<void>((r) => closing.close(() => r()))
  }
})

describe('smoke — stdio, over a real child process', () => {
  it('discovers, calls, and gates a tool from a spawned MCP server', async () => {
    const hub = realHub([
      {
        id: 'echosrv',
        name: 'echo-srv',
        // A real server names its tools freely: the server is `echosrv`, the
        // tool is `echo_text`. Cold-loading that name must still work.
        transport: 'stdio',
        command: process.execPath,
        args: [join(HERE, 'fixtures', 'echo-mcp-server.mjs')],
        origin: 'config',
      },
    ])
    hubs.push(hub)
    await assertWorking(hub, 'echosrv')
  })
})

describe('smoke — streamable http, over a real socket', () => {
  it('discovers, calls, and gates a tool from an http MCP server', async () => {
    const server = makeMcpServer()
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => 'smoke-http' })
    await server.connect(transport)

    http = createServer((req, res) => {
      void transport.handleRequest(req, res)
    })
    await new Promise<void>((r) => http!.listen(0, '127.0.0.1', r))
    const port = (http.address() as { port: number }).port

    const hub = realHub([
      {
        id: 'httpsrv',
        name: 'http-srv',
        transport: 'http',
        url: `http://127.0.0.1:${port}/mcp`,
        origin: 'config',
      },
    ])
    hubs.push(hub)
    await assertWorking(hub, 'httpsrv')
  })
})

describe('smoke — sse, over a real socket', () => {
  it('discovers, calls, and gates a tool from an sse MCP server', async () => {
    // SSE is the older transport: the client opens a GET stream, the server
    // answers with an endpoint to POST to. Both directions are real here.
    let transport: SSEServerTransport | undefined
    http = createServer((req, res) => {
      if (req.url === '/sse') {
        transport = new SSEServerTransport('/messages', res)
        void makeMcpServer().connect(transport)
        return
      }
      if (req.url?.startsWith('/messages') && transport) {
        void transport.handlePostMessage(req, res)
        return
      }
      res.writeHead(404).end()
    })
    await new Promise<void>((r) => http!.listen(0, '127.0.0.1', r))
    const port = (http.address() as { port: number }).port

    const hub = realHub([
      {
        id: 'ssesrv',
        name: 'sse-srv',
        transport: 'sse',
        url: `http://127.0.0.1:${port}/sse`,
        origin: 'config',
      },
    ])
    hubs.push(hub)
    await assertWorking(hub, 'ssesrv')
  })

  it('treats a declared http URL ending in /sse as sse', async () => {
    // Gateways routinely serve the older transport at that path; believing the
    // label over the URL makes a working server look unreachable.
    let transport: SSEServerTransport | undefined
    http = createServer((req, res) => {
      if (req.url === '/sse') {
        transport = new SSEServerTransport('/messages', res)
        void makeMcpServer().connect(transport)
        return
      }
      if (req.url?.startsWith('/messages') && transport) {
        void transport.handlePostMessage(req, res)
        return
      }
      res.writeHead(404).end()
    })
    await new Promise<void>((r) => http!.listen(0, '127.0.0.1', r))
    const port = (http.address() as { port: number }).port

    const hub = realHub([
      {
        id: 'mislabelled',
        name: 'mislabelled',
        transport: 'http',
        url: `http://127.0.0.1:${port}/sse`,
        origin: 'config',
      },
    ])
    hubs.push(hub)
    await assertWorking(hub, 'mislabelled')
  })
})

describe('smoke — a server that is not there', () => {
  it('isolates a dead stdio server without killing the hub', async () => {
    const hub = realHub([
      {
        id: 'ghost',
        name: 'ghost',
        transport: 'stdio',
        // Node itself, pointed at a script that is not there — a clean ENOENT
        // rather than a shell saying "not recognized as a command".
        command: process.execPath,
        args: [join(HERE, 'fixtures', 'does-not-exist.mjs')],
        origin: 'config',
      },
    ])
    hubs.push(hub)
    const r = await hub.load(['echo_text'])
    expect(r.loaded).toEqual([])
    // The failure names the server, and the hub survives it.
    expect(r.skipped[0]!.reason).toMatch(/ghost/)
    expect(hub.status()[0]!.state).toBe('error')

    // …and the ecosystem recovers: a loadable server still loads afterwards.
    const good = realHub([
      {
        id: 'ok',
        name: 'ok',
        transport: 'stdio',
        command: process.execPath,
        args: [join(HERE, 'fixtures', 'echo-mcp-server.mjs')],
        origin: 'config',
      },
    ])
    hubs.push(good)
    const ok = await good.load(['echo_text'])
    expect(ok.loaded.map((t) => t.name)).toEqual(['echo_text'])
  })

  it('reports an unreachable http server as an error, not a hang', async () => {
    const hub = realHub([
      {
        id: 'nobody',
        name: 'nobody',
        transport: 'http',
        // Port 1 is reserved and refuses instantly on every platform.
        url: 'http://127.0.0.1:1/mcp',
        origin: 'config',
      },
    ])
    hubs.push(hub)
    const r = await hub.load(['echo_text'])
    expect(r.loaded).toEqual([])
    expect(hub.status()[0]!.state).toBe('error')
  })
})
