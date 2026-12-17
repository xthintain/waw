/**
 * Native `bdy::*` handlers must keep the TS tool's argument shaping and error
 * sentences. The fake bdy-core echoes the request it received, so the test
 * checks the RPC method and the exact params map, not a rendered listing.
 */
import { chmod, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { CallToolResult } from '../src/agent/types.js'
import { WawTools, resolveWawToolsBinary } from '../src/host/native-tools/waw-tools.js'

const binary = resolveWawToolsBinary()

const FIXTURE = `#!/usr/bin/env node
import fs from 'node:fs'
let buffer = Buffer.alloc(0)
process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk])
  for (;;) {
    if (buffer.length < 4) return
    const size = buffer.readUInt32BE(0)
    if (buffer.length < 4 + size) return
    const request = JSON.parse(buffer.subarray(4, 4 + size).toString('utf8'))
    buffer = buffer.subarray(4 + size)
    if (process.env.REQUEST_LOG) fs.appendFileSync(process.env.REQUEST_LOG, JSON.stringify(request) + '\\n')
    let response
    if (request.method === 'netdisk.ls' && request.params && request.params.path === 'auth') {
      response = { id: request.id, ok: false, error: 'waiting for netdisk credentials' }
    } else {
      response = {
        id: request.id,
        ok: true,
        result: {
          method: request.method,
          params: request.params ?? null,
          items: [],
        },
      }
    }
    const payload = Buffer.from(JSON.stringify(response), 'utf8')
    const header = Buffer.alloc(4)
    header.writeUInt32BE(payload.length, 0)
    process.stdout.write(Buffer.concat([header, payload]))
  }
})
`

let dir: string
let tools: WawTools | null = null
const previous = process.env.BDY_CORE_BIN

function json(result: CallToolResult): Record<string, unknown> {
  const block = result.content[0]
  if (!block || block.type !== 'text') throw new Error('expected text result')
  return JSON.parse(block.text) as Record<string, unknown>
}

async function call(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  return tools!.call(name, args, {
    workspaceRoot: dir,
    host: { configDir: dir },
    timeoutMs: 5_000,
  })
}

// Like the other native parity suites, skip when the sidecar binary is not
// built (clean checkout). `bdy::*` is POSIX-only (WawTools.supports()), and the
// fixture is a `.mjs` script spawned directly by Rust, so skip on win32 too.
describe.skipIf(!binary || process.platform === 'win32')('native bdy tools', () => {
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'waw-native-bdy-tool-'))
    const bin = join(dir, 'fake-bdy-core.mjs')
    await writeFile(bin, FIXTURE, 'utf8')
    await chmod(bin, 0o755)
    process.env.BDY_CORE_BIN = bin
    process.env.REQUEST_LOG = join(dir, 'requests.log')
    tools = new WawTools(binary)
  })

  afterEach(() => {
    tools?.close()
    tools = null
    if (previous === undefined) delete process.env.BDY_CORE_BIN
    else process.env.BDY_CORE_BIN = previous
    delete process.env.REQUEST_LOG
  })

  it('keeps ls/seach/mkdir/rm/cp/mv parameter shapes', async () => {
    const ls = await call('bdy::ls', { path: '/x', space: 'home' })
    expect(json(ls)).toMatchObject({
      method: 'netdisk.ls',
      params: { path: '/x', space: 'home' },
    })

    const search = await call('bdy::search', { key: 'k', path: '/s', space: 'cmd' })
    expect(json(search)).toMatchObject({
      method: 'netdisk.search',
      params: { key: 'k', path: '/s', space: 'cmd' },
    })

    const mkdir = await call('bdy::mkdir', { path: '/m', parents: false, space: 'home' })
    expect(json(mkdir)).toMatchObject({
      method: 'netdisk.mkdir',
      params: { path: '/m', parents: false, space: 'home' },
    })

    const rm = await call('bdy::rm', { paths: ['a', ' ', 'b'], space: 'cmd' })
    expect(json(rm)).toMatchObject({
      method: 'netdisk.rm',
      params: { paths: ['a', 'b'], space: 'cmd' },
    })

    const cp = await call('bdy::cp', { from: '/a', to: '/b/', space: 'home' })
    expect(json(cp)).toMatchObject({
      method: 'netdisk.cp',
      params: { from: '/a', to: '/b/', space: 'home' },
    })

    const mv = await call('bdy::mv', { from: '/a', to: '/b/' })
    expect(json(mv)).toMatchObject({
      method: 'netdisk.mv',
      params: { from: '/a', to: '/b/' },
    })
  })

  it('returns the same required-argument sentences', async () => {
    expect((await call('bdy::search', {})).content[0]).toMatchObject({
      text: 'key is required',
    })
    expect((await call('bdy::mkdir', {})).content[0]).toMatchObject({
      text: 'path is required',
    })
    expect((await call('bdy::rm', {})).content[0]).toMatchObject({
      text: 'path or paths is required',
    })
    expect((await call('bdy::cp', { from: '/a' })).content[0]).toMatchObject({
      text: 'from and to are required',
    })
  })

  it('translates the three actionable bdy-core failures', async () => {
    const result = await call('bdy::ls', { path: 'auth' })
    expect(result.isError).toBe(true)
    expect(json(result)).toEqual({
      error: 'bdy::ls：未登录百度网盘。请打开 设置 → 百度网盘 扫码登录后重试。',
    })
  })

  it('records the native RPC method instead of a local file operation', async () => {
    await call('bdy::ls', { path: '/x' })
    const lines = (await readFile(process.env.REQUEST_LOG!, 'utf8')).trim().split('\n')
    const request = JSON.parse(lines.at(-1)!) as { method: string }
    expect(request.method).toBe('netdisk.ls')
  })
})
