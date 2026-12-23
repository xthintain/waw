import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  resolveWawToolsBinary,
  shutdownWawToolsSidecar,
  WawTools,
  WAW_TOOLS_SHUTDOWN_TIMEOUT_MS,
} from './waw-tools.js'

class FakeChild extends EventEmitter {
  killed = false
  exitCode: number | null = null
  kill = vi.fn((_signal?: NodeJS.Signals | number) => {
    this.killed = true
    return true
  })
}

function fakeRpc(call: (method: string, params?: unknown, timeoutMs?: number) => Promise<unknown>) {
  return { call: vi.fn(call), close: vi.fn() }
}

describe('waw-tools graceful shutdown (F35)', () => {
  it('sends the shutdown RPC and waits for the child to exit without force-killing', async () => {
    const child = new FakeChild()
    const rpc = fakeRpc(async () => ({ ok: true }))
    const pending = shutdownWawToolsSidecar(rpc, child, 500)
    // The frame is sent synchronously before awaiting the response.
    expect(rpc.call).toHaveBeenCalledTimes(1)
    expect(rpc.call.mock.calls[0]?.[0]).toBe('shutdown')
    expect(rpc.call.mock.calls[0]?.[2]).toBe(500)
    await Promise.resolve()
    child.exitCode = 0
    child.emit('exit', 0, null)
    await expect(pending).resolves.toBe('exited')
    expect(child.kill).not.toHaveBeenCalled()
    expect(rpc.close).toHaveBeenCalledTimes(1)
  })

  it('acknowledges the RPC but force-kills if the child never exits before the deadline', async () => {
    const child = new FakeChild()
    const rpc = fakeRpc(async () => ({ ok: true }))
    const outcome = await shutdownWawToolsSidecar(rpc, child, 30)
    expect(outcome).toBe('killed')
    expect(child.kill).toHaveBeenCalledWith('SIGKILL')
    expect(rpc.close).toHaveBeenCalledTimes(1)
  })

  it('force-kills when the shutdown RPC never responds', async () => {
    const child = new FakeChild()
    const rpc = fakeRpc(() => new Promise(() => {}))
    const outcome = await shutdownWawToolsSidecar(rpc, child, 30)
    expect(outcome).toBe('killed')
    expect(child.kill).toHaveBeenCalledWith('SIGKILL')
  })

  it('force-kills immediately when there is a child but no RPC channel', async () => {
    const child = new FakeChild()
    const outcome = await shutdownWawToolsSidecar(null, child, 500)
    expect(outcome).toBe('killed')
    expect(child.kill).toHaveBeenCalledTimes(1)
  })

  it('treats an already-exited child as gone without killing or calling RPC', async () => {
    const child = new FakeChild()
    child.exitCode = 0
    const rpc = fakeRpc(async () => ({ ok: true }))
    const outcome = await shutdownWawToolsSidecar(rpc, child, 500)
    expect(outcome).toBe('exited')
    expect(rpc.call).not.toHaveBeenCalled()
    expect(child.kill).not.toHaveBeenCalled()
    expect(rpc.close).toHaveBeenCalledTimes(1)
  })

  it('uses a short default shutdown timeout', () => {
    expect(WAW_TOOLS_SHUTDOWN_TIMEOUT_MS).toBeLessThanOrEqual(2000)
    expect(WAW_TOOLS_SHUTDOWN_TIMEOUT_MS).toBeGreaterThanOrEqual(500)
  })
})

const binary = resolveWawToolsBinary()

describe.skipIf(!binary)('WawTools allowedRoots contract (REAUDIT-12)', () => {
  it('rejects unauthorized call and shell.start until allowRoot registers the root', async () => {
    const root1 = mkdtempSync(join(tmpdir(), 'waw-roots-1-'))
    const root2 = mkdtempSync(join(tmpdir(), 'waw-roots-2-'))
    const client = new WawTools(binary, { allowedRoots: [root1] })
    try {
      const allowed = await client.call('misc::echo', { text: 'ok' }, { workspaceRoot: root1 })
      expect(allowed.isError).not.toBe(true)

      const denied = await client.call('misc::echo', { text: 'nope' }, { workspaceRoot: root2 })
      expect(denied.isError).toBe(true)
      const deniedText = denied.content.find((b) => b.type === 'text')?.text ?? ''
      expect(deniedText).toContain('workspaceRoot not in allowed roots')

      await expect(
        client.request('shell.start', { command: 'echo blocked', cwd: root2 }),
      ).rejects.toThrow(/cwd not in allowed roots/)

      await client.allowRoot(root2)
      const granted = await client.call('misc::echo', { text: 'now-ok' }, { workspaceRoot: root2 })
      expect(granted.isError).not.toBe(true)
    } finally {
      client.close()
      rmSync(root1, { recursive: true, force: true })
      rmSync(root2, { recursive: true, force: true })
    }
  })

  it('denies all calls when initialized with empty allowedRoots', async () => {
    const root = mkdtempSync(join(tmpdir(), 'waw-roots-empty-'))
    const client = new WawTools(binary, { allowedRoots: [] })
    try {
      const denied = await client.call('misc::echo', { text: 'blocked' }, { workspaceRoot: root })
      expect(denied.isError).toBe(true)
      const deniedText = denied.content.find((b) => b.type === 'text')?.text ?? ''
      expect(deniedText).toContain('workspaceRoot not in allowed roots')
    } finally {
      client.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
