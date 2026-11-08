/**
 * The child process is the only way to clear a wedged bdy-core: Go holds a
 * process-wide mutex around every RPC and has no HTTP timeout of its own, so a
 * timed-out netdisk call may still be running. These tests drive a real
 * subprocess over the frame protocol — a fake binary that answers `ping`, never
 * answers `slow`, and records each start — so "recycle on timeout" is proven to
 * spawn a fresh process rather than a stubbed promise.
 */
import { chmod, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BdyCore } from './bdy-core.js'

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
    try {
      request = JSON.parse(buffer.subarray(4, 4 + size).toString('utf8'))
    } catch {
      return
    }
    buffer = buffer.subarray(4 + size)
    // "slow" models a request Go is still working on: no answer, ever.
    if (request.method === 'slow') continue
    const payload = Buffer.from(
      JSON.stringify({ id: request.id, ok: true, result: { pong: true } }),
      'utf8',
    )
    const header = Buffer.alloc(4)
    header.writeUInt32BE(payload.length, 0)
    process.stdout.write(Buffer.concat([header, payload]))
  }
})
`

let dir: string
let spawnLog: string
let core: BdyCore | null = null
const previous = process.env.BDY_CORE_BIN

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'waw-bdy-core-'))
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

/**
 * Wait until the fixture has actually started before timing it out.
 *
 * Under a loaded suite Node can take longer to boot than the tiny timeout used
 * here, and killing a child that never ran would make these tests measure CPU
 * contention instead of the recycle rule.
 */
async function waitForSpawns(count: number): Promise<void> {
  const deadline = Date.now() + 5_000
  while (Date.now() < deadline) {
    if ((await spawnCount()) >= count) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`fixture did not start ${count} time(s)`)
}

describe('BdyCore', () => {
  it('answers a normal call from one child', async () => {
    core = new BdyCore(dir)
    await expect(core.call('ping', {}, { timeoutMs: 2_000 })).resolves.toEqual({ pong: true })
    expect(await spawnCount()).toBe(1)
  })

  it('recycles the child after a timeout only when asked', async () => {
    core = new BdyCore(dir)
    // Warm-up: the child is definitely booted before the short timeout runs.
    await core.call('ping', {}, { timeoutMs: 10_000 })
    const slow = core.call('slow', {}, { timeoutMs: 300, recycleOnTimeout: true })
    await expect(slow).rejects.toThrow('已重启同步进程')
    // The wedged child is gone and the next call is served by a new one.
    await expect(core.call('ping', {}, { timeoutMs: 2_000 })).resolves.toEqual({ pong: true })
    await waitForSpawns(2)
    expect(await spawnCount()).toBe(2)
  })

  it('leaves the child alone on a timeout by default', async () => {
    core = new BdyCore(dir)
    await core.call('ping', {}, { timeoutMs: 10_000 })
    const slow = core.call('slow', {}, { timeoutMs: 300 })
    await expect(slow).rejects.toThrow(/timed out/)
    expect(await spawnCount()).toBe(1)
  })
})
