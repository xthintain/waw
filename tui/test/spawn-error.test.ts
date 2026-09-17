/**
 * The reason a plugin server failed must be the REAL one.
 *
 * A program that does not exist produced `MCP error -32000: Connection closed`:
 * true, and useless. The child never started, so the protocol layer has nothing to
 * report, and the cause is two layers below the message the user reads. These tests
 * pin both halves of the fix — the lookup, and the fact that it only ever ADDS a
 * diagnosis to a failure that already happened.
 */
import { describe, expect, it } from 'vitest'
import { basename, dirname, delimiter, extname } from 'node:path'
import { commandExists } from '../src/plugin-hub/command-exists.js'
import { McpConnection } from '../src/plugin-hub/mcp-client.js'
import { buildTransport } from '../src/plugin-hub/transports.js'
import { sdkTransports } from '../src/plugin-hub/sdk-transports.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import type { PluginServer } from '../src/plugin-hub/types.js'

const srv = (over: Partial<PluginServer> = {}): PluginServer => ({
  id: 'x',
  name: 'x',
  transport: 'stdio',
  command: process.execPath,
  origin: 'local',
  ...over,
})

describe('resolving a command', () => {
  it('accepts an absolute path that exists', () => {
    expect(commandExists(process.execPath)).toBe(true)
  })

  it('finds a program by searching PATH, not just by path', () => {
    // A bare name (`node`, `npx`) is the common case in a plugin declaration, so
    // the PATH walk is the branch that matters. It can only be exercised when the
    // interpreter's own directory IS on PATH — otherwise there is nothing to find.
    const dir = dirname(process.execPath)
    const onPath = (process.env.PATH ?? process.env.Path ?? '')
      .split(delimiter)
      .some((d) => d && d.toLowerCase() === dir.toLowerCase())
    if (!onPath) return
    const bare = basename(process.execPath, extname(process.execPath))
    expect(commandExists(bare)).toBe(true)
  })

  it('rejects a program that is not there', () => {
    expect(commandExists('definitely-not-a-real-binary-xyz')).toBe(false)
  })

  it('rejects a path that does not exist', () => {
    expect(commandExists('/definitely/not/here/nope.exe')).toBe(false)
  })

  it('rejects empty input rather than searching for ""', () => {
    expect(commandExists('   ')).toBe(false)
  })
})

describe('a failed spawn says why', () => {
  it('names the missing program instead of "Connection closed"', async () => {
    const server = srv({ id: 'broken-srv', name: 'broken-srv', command: 'no-such-program-xyz' })
    const conn = new McpConnection(server, {
      client: new Client({ name: 'waw-test', version: '0' }),
      transport: buildTransport(server, sdkTransports),
    })
    const err = await conn.connect().then(
      () => null,
      (e: Error) => e,
    )
    expect(err).toBeInstanceOf(Error)
    // The server is named (existing behaviour) AND the reason is the real one.
    expect(err!.message).toContain('broken-srv')
    expect(err!.message).toMatch(/command not found/i)
    expect(err!.message).toContain('no-such-program-xyz')
  }, 20_000)

  it('keeps the SDK message when the program IS resolvable', async () => {
    // The hint must never replace a genuine protocol failure: here the program
    // exists (it exits immediately, so the handshake fails for another reason).
    const server = srv({ id: 'exits-at-once', command: process.execPath, args: ['-e', ''] })
    const conn = new McpConnection(server, {
      client: new Client({ name: 'waw-test', version: '0' }),
      transport: buildTransport(server, sdkTransports),
    })
    const err = await conn.connect().then(
      () => null,
      (e: Error) => e,
    )
    expect(err!.message).toContain('exits-at-once')
    expect(err!.message).not.toMatch(/command not found/i)
  }, 20_000)
})
