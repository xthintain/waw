import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { BdyController } from '../src/api/bdy.controller'
import { BdyRestoreService } from '../src/business/bdy/bdy-restore.service'

const root = '/tmp/restore-project'
const target = {
  llmMessages: [{ role: 'user' as const, content: 'target' }],
  uiMessages: [
    { id: 'target', role: 'user' as const, text: 'target', createdAt: '2026-01-01T00:00:00.000Z' },
  ],
  checkpoint: null,
}
const previous = {
  llmMessages: [{ role: 'user' as const, content: 'previous' }],
  uiMessages: [
    {
      id: 'previous',
      role: 'user' as const,
      text: 'previous',
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  ],
  checkpoint: null,
}

function request() {
  return {
    headers: { 'x-request-id': 'restore-request' },
    id: 'fallback',
    user: { sub: 'u1' },
  } as never
}

function build(coreCall: ReturnType<typeof vi.fn>, importMemorySnapshot: ReturnType<typeof vi.fn>) {
  const memory = {
    exportMemorySnapshot: vi.fn(() => previous),
    importMemorySnapshot,
  }
  const projects = {
    list: vi.fn(async () => [
      {
        id: 'wp1',
        userId: 'u1',
        name: 'project',
        primaryRoot: root,
        extraRoots: [],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ]),
  }
  const settings = {
    get: vi.fn(async () => ({
      workspaceRoot: root,
      shell: { whitelist: [], blacklist: [], allowCustomCwd: false },
      shellProxy: {},
      updatedAt: '2026-01-01T00:00:00.000Z',
    })),
  }
  return new BdyController(
    { call: coreCall } as never,
    new BdyRestoreService(memory as never),
    projects as never,
    settings as never,
  )
}

describe('BdyController restore compensation transaction', () => {
  it('aborts staged files when target conversation persistence fails', async () => {
    const coreCall = vi.fn(async (method: string) => {
      if (method === 'tree.restore.recover') return { ok: true, result: { phase: 'none' } }
      if (method === 'tree.restore.prepare') {
        return { ok: true, result: { txId: 'tx-1', commitId: 'c1', conversation: target } }
      }
      if (method === 'tree.restore.abort') return { ok: true, result: { aborted: true } }
      throw new Error(`unexpected rpc ${method}`)
    })
    const importMemorySnapshot = vi.fn(async () => {
      throw new Error('pg unavailable')
    })
    const controller = build(coreCall, importMemorySnapshot)

    await expect(
      controller.switchTo(request(), { root, commitId: 'c1', sessionId: 's1' }),
    ).rejects.toThrow('pg unavailable')
    expect(coreCall.mock.calls.map(([method]) => method)).toEqual([
      'tree.restore.recover',
      'tree.restore.prepare',
      'tree.restore.abort',
    ])
    expect(importMemorySnapshot).toHaveBeenCalledTimes(1)
    expect(importMemorySnapshot).toHaveBeenCalledWith('s1', 'u1', target)
  })

  it('aborts file transaction and restores previous conversation when file commit fails', async () => {
    const coreCall = vi.fn(async (method: string) => {
      if (method === 'tree.restore.recover') return { ok: true, result: { phase: 'none' } }
      if (method === 'tree.restore.prepare') {
        return { ok: true, result: { txId: 'tx-2', commitId: 'c1', conversation: target } }
      }
      if (method === 'tree.restore.commit')
        return { ok: false, error: 'checkout ref update failed' }
      if (method === 'tree.restore.abort') return { ok: true, result: { aborted: true } }
      throw new Error(`unexpected rpc ${method}`)
    })
    const importMemorySnapshot = vi.fn(async () => undefined)
    const controller = build(coreCall, importMemorySnapshot)

    await expect(
      controller.switchTo(request(), { root, commitId: 'c1', sessionId: 's1' }),
    ).rejects.toThrow('checkout ref update failed')
    // commit owns and consumes the native transaction; it rolls files back
    // internally, so the controller must not issue a duplicate abort.
    expect(coreCall.mock.calls.map(([method]) => method)).toEqual([
      'tree.restore.recover',
      'tree.restore.prepare',
      'tree.restore.commit',
    ])
    expect(importMemorySnapshot).toHaveBeenCalledTimes(2)
    expect(importMemorySnapshot).toHaveBeenNthCalledWith(1, 's1', 'u1', target)
    expect(importMemorySnapshot).toHaveBeenNthCalledWith(2, 's1', 'u1', previous)
  })

  it('retains target conversation and durable saga when post-commit cleanup fails', async () => {
    await fs.rm(join(root, '.bdynd'), { recursive: true, force: true })
    const coreCall = vi.fn(async (method: string) => {
      if (method === 'tree.restore.recover') {
        const calls = coreCall.mock.calls.filter(([name]) => name === method).length
        if (calls === 1) return { ok: true, result: { phase: 'none' } }
        return { ok: false, error: 'finalize journal unavailable' }
      }
      if (method === 'tree.restore.prepare')
        return { ok: true, result: { txId: 'tx-3', commitId: 'c1', conversation: target } }
      if (method === 'tree.restore.commit') return { ok: true, result: { commitId: 'c1' } }
      throw new Error(`unexpected rpc `)
    })
    const importMemorySnapshot = vi.fn(async () => undefined)
    const controller = build(coreCall, importMemorySnapshot)

    await expect(
      controller.switchTo(request(), { root, commitId: 'c1', sessionId: 's1' }),
    ).rejects.toThrow('finalize journal unavailable')
    expect(importMemorySnapshot).toHaveBeenCalledTimes(1)
    expect(importMemorySnapshot).toHaveBeenCalledWith('s1', 'u1', target)
    await expect(
      fs.readFile(join(root, '.bdynd', 'agent-restore-saga.json'), 'utf8'),
    ).resolves.toContain('native_committed')
    await fs.rm(join(root, '.bdynd'), { recursive: true, force: true })
  })

  it('imports empty conversation when the node has no saved chat', async () => {
    const empty = { llmMessages: [], uiMessages: [], checkpoint: null }
    const coreCall = vi.fn(async (method: string) => {
      if (method === 'tree.restore.recover') return { ok: true, result: { phase: 'none' } }
      if (method === 'tree.restore.prepare')
        return { ok: true, result: { txId: 'tx-4', commitId: 'c1' } }
      if (method === 'tree.restore.commit') return { ok: true, result: { commitId: 'c1' } }
      throw new Error(`unexpected rpc ${method}`)
    })
    const importMemorySnapshot = vi.fn(async () => undefined)
    const controller = build(coreCall, importMemorySnapshot)

    await controller.switchTo(request(), { root, commitId: 'c1', sessionId: 's1' })
    expect(importMemorySnapshot).toHaveBeenCalledWith('s1', 'u1', empty)
  })
})
