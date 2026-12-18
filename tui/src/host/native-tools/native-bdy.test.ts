/**
 * The single-owner rule: native/waw-tools spawns bdy-core, the TS BdyCore
 * reaches it through NativeBdyTransport. A real sidecar and a fake bdy-core
 * prove the queue's timeout/recycle path survives the extra hop.
 */
import { chmod, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BdyCore } from '../bdy/bdy-core.js'
import { NativeBdyTransport } from './native-bdy.js'
import { WawTools } from './waw-tools.js'

const FIXTURE = `#!/usr/bin/env node
import fs from 'node:fs'
if (process.env.SPAWN_LOG) fs.appendFileSync(process.env.SPAWN_LOG, String(process.pid) + '\\n')
let buffer = Buffer.alloc(0)
process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk])
  for (;;) {
    if (buffer.length < 4) return
    const size = buffer.readUInt32BE(0)
    if (buffer.length < 4 + size) return
    let request
    try { request = JSON.parse(buffer.subarray(4, 4 + size).toString('utf8')) } catch { return }
    buffer = buffer.subarray(4 + size)
    if (request.method === 'slow') continue
    const payload = Buffer.from(JSON.stringify({ id: request.id, ok: true, result: { pong: true, method: request.method } }), 'utf8')
    const header = Buffer.alloc(4)
    header.writeUInt32BE(payload.length, 0)
    process.stdout.write(Buffer.concat([header, payload]))
  }
})
`

let dir: string
let spawnLog: string
let tools: WawTools | null = null
let core: BdyCore | null = null
const previous = process.env.BDY_CORE_BIN

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'waw-native-bdy-'))
  const bin = join(dir, 'fake-bdy-core.mjs')
  await writeFile(bin, FIXTURE, 'utf8')
  await chmod(bin, 0o755)
  spawnLog = join(dir, 'spawns.log')
  process.env.BDY_CORE_BIN = bin
  process.env.SPAWN_LOG = spawnLog
})

afterEach(async () => {
  await core?.stopAndWait()
  core = null
  tools?.close()
  tools = null
  if (previous === undefined) delete process.env.BDY_CORE_BIN
  else process.env.BDY_CORE_BIN = previous
  delete process.env.SPAWN_LOG
})

async function spawnCount(): Promise<number> {
  try {
    return (await readFile(spawnLog, 'utf8')).trim().split('\n').filter(Boolean).length
  } catch {
    return 0
  }
}

describe('NativeBdyTransport', () => {
  it('forwards a normal call through the Rust sidecar', async () => {
    tools = new WawTools()
    core = new BdyCore(dir, new NativeBdyTransport(tools, dir))
    await expect(core.call('ping', {}, { timeoutMs: 2_000 })).resolves.toEqual({
      pong: true,
      method: 'ping',
    })
    expect(await spawnCount()).toBe(1)
  })

  it('recycles the native child on a timeout', async () => {
    tools = new WawTools()
    core = new BdyCore(dir, new NativeBdyTransport(tools, dir))
    // Ensure the first child has finished booting before racing a 150ms timeout
    // (on Windows Node startup can take ~200ms).
    await expect(core.call('ping', {}, { timeoutMs: 2_000 })).resolves.toEqual({
      pong: true,
      method: 'ping',
    })
    expect(await spawnCount()).toBe(1)
    await expect(core.call('slow', {}, { timeoutMs: 150, recycleOnTimeout: true })).rejects.toThrow(
      '百度网盘请求超时',
    )
    await expect(core.call('ping', {}, { timeoutMs: 2_000 })).resolves.toEqual({
      pong: true,
      method: 'ping',
    })
    expect(await spawnCount()).toBe(2)
  })
})
