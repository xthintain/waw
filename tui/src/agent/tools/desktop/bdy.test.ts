/**
 * The `bdy::*` handlers.
 *
 * Three failure modes have to read differently, because they send the user to
 * three different places: no port (this host has no bdy-core), no binary (run
 * the build), no login (open the settings panel). A single "netdisk unavailable"
 * for all three would be a message the reader cannot act on.
 */
import { describe, expect, it, vi } from 'vitest'
import { ToolRegistry } from '../../tool-registry.js'
import type { BdyNetdiskPort } from '../../desktop-ports/types.js'
import type { CallToolResult, ToolContext } from '../../types.js'
import { netdiskErrorText, registerDesktopBdyTools } from './bdy.js'

function text(res: CallToolResult): string {
  const first = res.content[0]
  return first && first.type === 'text' ? first.text : ''
}

function json(res: CallToolResult): Record<string, unknown> {
  return JSON.parse(text(res)) as Record<string, unknown>
}

const ctx: ToolContext = {
  requestId: 't',
  signal: new AbortController().signal,
  workspaceRoot: '/w',
}

function port(overrides: Partial<BdyNetdiskPort> = {}): BdyNetdiskPort {
  return {
    available: () => true,
    unavailableReason: () => 'bdy-core not built',
    ls: vi.fn(async () => ({ path: '/apps/baiduyunStorage', entries: [] })),
    search: vi.fn(async () => ({ path: '/', key: 'a', entries: [] })),
    mkdir: vi.fn(async () => ({ created: '/apps/x' })),
    rm: vi.fn(async () => ({ deleted: ['/apps/x'] })),
    cp: vi.fn(async () => ({
      from: '/apps/a',
      to: '/apps/b',
      opera: 'copy' as const,
      destDir: '/apps',
      newName: 'b',
    })),
    mv: vi.fn(async () => ({
      from: '/apps/a',
      to: '/apps/b',
      opera: 'move' as const,
      destDir: '/apps',
      newName: 'b',
    })),
    ...overrides,
  }
}

function build(p?: BdyNetdiskPort) {
  const registry = new ToolRegistry()
  registerDesktopBdyTools(registry, p)
  return registry
}

describe('bdy::* handlers', () => {
  it('registers all six even with no port, so the catalogue is host-independent', () => {
    const registry = build()
    const names = registry.list().map((t) => t.name)
    expect(names).toEqual(['bdy::ls', 'bdy::search', 'bdy::mkdir', 'bdy::rm', 'bdy::cp', 'bdy::mv'])
    // Cloud paths are not workspace paths: the remote router must not claim them.
    for (const t of registry.list()) expect(t.scope).toBe('host')
  })

  it('says the host is unwired, not that netdisk is broken', async () => {
    const registry = build()
    const res = await registry.get('bdy::ls')!.handler({}, ctx)
    expect(res.isError).toBe(true)
    expect(text(res)).toContain('未接线 bdy-core')
  })

  it('passes on what the port says when bdy-core is missing', async () => {
    const registry = build(port({ available: () => false }))
    const res = await registry.get('bdy::ls')!.handler({}, ctx)
    expect(res.isError).toBe(true)
    expect(text(res)).toContain('bdy-core not built')
  })

  it('forwards each command with the params it documents', async () => {
    const p = port()
    const registry = build(p)
    await registry.get('bdy::ls')!.handler({ path: 'logs', space: 'cmd' }, ctx)
    expect(p.ls).toHaveBeenCalledWith({ path: 'logs', space: 'cmd' })

    await registry.get('bdy::search')!.handler({ key: 'report' }, ctx)
    expect(p.search).toHaveBeenCalledWith({ key: 'report' })

    await registry.get('bdy::mkdir')!.handler({ path: 'x', parents: false }, ctx)
    expect(p.mkdir).toHaveBeenCalledWith({ path: 'x', parents: false })

    await registry.get('bdy::rm')!.handler({ paths: ['a', 'b'] }, ctx)
    expect(p.rm).toHaveBeenCalledWith({ paths: ['a', 'b'] })

    await registry.get('bdy::cp')!.handler({ from: 'a', to: 'b/' }, ctx)
    expect(p.cp).toHaveBeenCalledWith({ from: 'a', to: 'b/' })

    await registry.get('bdy::mv')!.handler({ from: 'a', to: 'b' }, ctx)
    expect(p.mv).toHaveBeenCalledWith({ from: 'a', to: 'b' })
  })

  it('returns the listing intact, because the desktop renders it as a file list', async () => {
    const p = port({
      ls: async () => ({
        path: '/apps/baiduyunStorage/logs',
        entries: [{ path: '/apps/x', name: 'x', size: 3, isDir: false, mtime: 1_700_000_000 }],
      }),
    })
    const registry = build(p)
    const res = await registry.get('bdy::ls')!.handler({ path: 'logs' }, ctx)
    expect(res.isError).toBeFalsy()
    expect(json(res)).toMatchObject({
      path: '/apps/baiduyunStorage/logs',
      entries: [{ name: 'x', isDir: false }],
    })
  })

  it('refuses an empty required argument instead of asking the cloud', async () => {
    const p = port()
    const registry = build(p)
    expect((await registry.get('bdy::search')!.handler({}, ctx)).isError).toBe(true)
    expect((await registry.get('bdy::mkdir')!.handler({}, ctx)).isError).toBe(true)
    expect((await registry.get('bdy::rm')!.handler({}, ctx)).isError).toBe(true)
    expect((await registry.get('bdy::cp')!.handler({ from: 'a' }, ctx)).isError).toBe(true)
    expect(p.search).not.toHaveBeenCalled()
    expect(p.rm).not.toHaveBeenCalled()
  })

  it('turns a login refusal into the instruction that fixes it', async () => {
    const p = port({
      ls: async () => {
        throw new Error('waiting for netdisk credentials')
      },
      search: async () => {
        throw new Error('netdisk credentials expired')
      },
      mkdir: async () => {
        throw new Error('netdisk request timeout: context deadline exceeded')
      },
      rm: async () => {
        throw new Error('cmd space path must be under /apps/baiduyunStorage')
      },
    })
    const registry = build(p)

    const notLoggedIn = json(await registry.get('bdy::ls')!.handler({}, ctx))
    expect(String(notLoggedIn.error)).toContain('设置 → 百度网盘')

    const expired = json(await registry.get('bdy::search')!.handler({ key: 'a' }, ctx))
    expect(String(expired.error)).toContain('重新扫码登录')

    const timedOut = json(await registry.get('bdy::mkdir')!.handler({ path: 'x' }, ctx))
    expect(String(timedOut.error)).toContain('未确认是否已生效')

    // Everything else keeps Go's words: they name the path that was wrong.
    const badPath = json(await registry.get('bdy::rm')!.handler({ path: '/etc' }, ctx))
    expect(String(badPath.error)).toContain('/apps/baiduyunStorage')
  })
})

describe('netdiskErrorText', () => {
  it('leaves an unrecognised message alone', () => {
    expect(netdiskErrorText('bdy::ls', 'boom')).toBe('bdy::ls：boom')
  })
})
