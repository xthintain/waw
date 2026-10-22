/**
 * The MCP client — connect to a server, list its tools, forward calls.
 *
 * One connection owns one server's lifecycle: connect, enumerate, and answer
 * `callTool` by proxy. It knows nothing about the built-in tools, and the
 * built-in layer knows nothing about MCP — the client speaks only the plugin
 * ecosystem's own types, so neither side can grow a dependency on the other.
 *
 * Everything the SDK provides is injected (client + transport), so the whole
 * lifecycle is testable without spawning a process or opening a socket.
 */
import { describe, expect, it, vi } from 'vitest'
import { McpConnection } from '../src/plugin-hub/mcp-client.js'
import type { PluginServer } from '../src/plugin-hub/types.js'

const srv: PluginServer = {
  id: 'fs',
  name: 'filesystem',
  transport: 'stdio',
  command: 'node',
  origin: 'config',
}

/** A stand-in for the SDK Client, recording every call made to it. */
function fakeClient(over: Record<string, unknown> = {}) {
  const calls: Array<{ method: string; args: unknown }> = []
  return {
    calls,
    connect: vi.fn(async () => {}),
    listTools: vi.fn(async () => ({
      tools: [
        {
          name: 'read_file',
          description: 'Read a file',
          inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
        },
      ],
    })),
    callTool: vi.fn(async (a: unknown) => {
      calls.push({ method: 'callTool', args: a })
      return { content: [{ type: 'text', text: 'file contents' }] }
    }),
    close: vi.fn(async () => {}),
    ...over,
  }
}

const transport = { start: vi.fn(), send: vi.fn(), close: vi.fn() } as never

const mk = (client = fakeClient(), server = srv) =>
  new McpConnection(server, { client: client as never, transport, timeoutMs: 1000 })

describe('McpConnection — enumerating a server', () => {
  it('connects over the injected transport', async () => {
    const c = fakeClient()
    await mk(c).connect()
    expect(c.connect).toHaveBeenCalledWith(transport, expect.anything())
  })

  it('lists tools as the ecosystem’s own type, stamped with the server', async () => {
    const conn = mk()
    await conn.connect()
    const tools = await conn.listTools()
    expect(tools).toHaveLength(1)
    expect(tools[0]).toMatchObject({
      name: 'read_file',
      serverId: 'fs',
      serverName: 'filesystem',
    })
    // The schema rides along untouched — `load` shows it, `search` never does.
    expect(tools[0]!.inputSchema.properties).toHaveProperty('path')
  })

  it('rejects a duplicate tool name from one server', async () => {
    const c = fakeClient({
      listTools: vi.fn(async () => ({
        tools: [
          { name: 'dup', inputSchema: { type: 'object' } },
          { name: 'dup', inputSchema: { type: 'object' } },
        ],
      })),
    })
    await expect(mk(c).listTools()).rejects.toThrow(/duplicate/i)
  })

  it('tolerates a tool with no description or schema', async () => {
    const c = fakeClient({
      listTools: vi.fn(async () => ({ tools: [{ name: 'bare' }] })),
    })
    const [t] = await mk(c).listTools()
    expect(t!.name).toBe('bare')
    expect(t!.inputSchema).toEqual({ type: 'object', properties: {} })
  })
})

describe('McpConnection — forwarding a call', () => {
  it('passes the arguments through and maps text results back', async () => {
    const conn = mk()
    await conn.connect()
    const r = await conn.call('read_file', { path: '/etc/hosts' })
    expect(r.isError).toBeFalsy()
    expect(r.content[0]).toEqual({ type: 'text', text: 'file contents' })
  })

  it('keeps a non-text content block as JSON text rather than dropping it', async () => {
    // Losing an image block silently would look like a tool that "returned
    // nothing" — the reader would have no way to tell.
    const c = fakeClient({
      callTool: vi.fn(async () => ({ content: [{ type: 'image', data: 'AAA' }] })),
    })
    const conn = mk(c)
    await conn.connect()
    const r = await conn.call('shot', {})
    expect(r.content[0]!.type).toBe('text')
    expect((r.content[0] as { text: string }).text).toContain('AAA')
  })

  it('surfaces a tool-level error as isError, not as a thrown exception', async () => {
    // The model must SEE the failure so it can react; an exception would just
    // abort the run.
    const c = fakeClient({
      callTool: vi.fn(async () => ({
        content: [{ type: 'text', text: 'no such file' }],
        isError: true,
      })),
    })
    const conn = mk(c)
    await conn.connect()
    const r = await conn.call('read_file', {})
    expect(r.isError).toBe(true)
  })

  it('explains a connection failure instead of letting the SDK error escape raw', async () => {
    const c = fakeClient({ connect: vi.fn(async () => Promise.reject(new Error('spawn ENOENT'))) })
    await expect(mk(c).connect()).rejects.toThrow(/filesystem/)
  })
})

describe('McpConnection — closing', () => {
  it('closes the client once, and a second close is harmless', async () => {
    const c = fakeClient()
    const conn = mk(c)
    await conn.connect()
    await conn.close()
    await conn.close()
    expect(c.close).toHaveBeenCalledTimes(1)
  })

  it('does not close a client that never connected', async () => {
    const c = fakeClient()
    await mk(c).close()
    expect(c.close).not.toHaveBeenCalled()
  })
})

describe('McpConnection — the reported path never leaks a raw SDK error object', () => {
  it('reports connect failures with the server name attached', async () => {
    const c = fakeClient({ connect: vi.fn(async () => Promise.reject(new Error('ECONNREFUSED'))) })
    const err = await mk(c)
      .connect()
      .catch((e: Error) => e)
    expect((err as Error).message).toContain('ECONNREFUSED')
    expect((err as Error).message).toContain('filesystem')
  })
})
