/**
 * The `bdy::*` handlers and HITL confirmation gate.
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
import { bdyConfirmGate, netdiskErrorText, registerDesktopBdyTools } from './bdy.js'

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

const approved: ToolContext = { ...ctx, confirmApproved: true }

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

  it('returns rustOnlyResult for safe or approved calls without executing via the TS port', async () => {
    const p = port()
    const registry = build(p)

    for (const [name, args, callCtx] of [
      ['bdy::ls', { path: 'logs', space: 'cmd' }, ctx],
      ['bdy::search', { key: 'report' }, ctx],
      ['bdy::mkdir', { path: 'x', parents: false }, ctx],
      ['bdy::rm', { paths: ['a', 'b'] }, approved],
      ['bdy::cp', { from: 'a', to: 'b/' }, ctx],
      ['bdy::mv', { from: 'a', to: 'b' }, ctx],
    ] as const) {
      const res = await registry.get(name)!.handler(args, callCtx)
      expect(res.isError).toBe(true)
      expect(text(res)).toContain('waw-tools 原生运行时')
      expect(text(res)).toContain(name)
    }

    expect(p.search).not.toHaveBeenCalled()
    expect(p.mkdir).not.toHaveBeenCalled()
    expect(p.rm).not.toHaveBeenCalled()
    expect(p.cp).not.toHaveBeenCalled()
    expect(p.mv).not.toHaveBeenCalled()
  })

  it('refuses an empty required argument instead of asking for confirmation', async () => {
    const p = port()
    const registry = build(p)
    const rmRes = await registry.get('bdy::rm')!.handler({}, ctx)
    const cpRes = await registry.get('bdy::cp')!.handler({ from: 'a' }, ctx)
    expect(rmRes.isError).toBe(true)
    expect(text(rmRes)).toContain('path or paths is required')
    expect(cpRes.isError).toBe(true)
    expect(text(cpRes)).toContain('from and to are required')
    expect(p.rm).not.toHaveBeenCalled()
    expect(p.cp).not.toHaveBeenCalled()
  })

  it('asks for confirmation before bdy::rm and does not call the port', async () => {
    const p = port()
    const registry = build(p)
    const asked = json(
      await registry.get('bdy::rm')!.handler({ path: 'a', paths: ['b/c'], space: 'home' }, ctx),
    )
    expect(asked).toMatchObject({
      __waw_tool_confirm_required__: true,
      tool: 'bdy::rm',
    })
    expect(String(asked.prompt)).toContain('home')
    expect(String(asked.prompt)).toContain('a')
    expect(String(asked.prompt)).toContain('b/c')
    expect(p.rm).not.toHaveBeenCalled()
  })

  it('asks before copying/moving into home or onto an existing destination', async () => {
    const p = port({
      ls: vi.fn(async () => ({
        path: '/apps',
        entries: [{ path: '/apps/b', name: 'b', size: 1, isDir: false, mtime: 1 }],
      })),
    })
    const registry = build(p)

    const conflict = json(await registry.get('bdy::cp')!.handler({ from: 'a', to: 'b' }, ctx))
    expect(conflict).toMatchObject({
      __waw_tool_confirm_required__: true,
      tool: 'bdy::cp',
    })
    expect(String(conflict.prompt)).toContain('/apps/b')
    expect(p.cp).not.toHaveBeenCalled()

    const home = json(
      await registry.get('bdy::mv')!.handler({ from: 'a', to: 'b', space: 'home' }, ctx),
    )
    expect(home).toMatchObject({ __waw_tool_confirm_required__: true, tool: 'bdy::mv' })
    expect(p.mv).not.toHaveBeenCalled()

    const overwrite = json(
      await registry.get('bdy::cp')!.handler({ from: 'a', to: 'b', overwrite: true }, ctx),
    )
    expect(overwrite).toMatchObject({ __waw_tool_confirm_required__: true, tool: 'bdy::cp' })
    expect(p.cp).not.toHaveBeenCalled()

    // Approved calls pass the gate and fall through to rustOnlyResult.
    const afterApproval = await registry
      .get('bdy::cp')!
      .handler({ from: 'a', to: 'b', overwrite: true }, approved)
    expect(afterApproval.isError).toBe(true)
    expect(text(afterApproval)).toContain('waw-tools 原生运行时')
    expect(p.cp).not.toHaveBeenCalled()
  })

  it('does not ask for a safe copy to a fresh destination', async () => {
    const p = port({
      ls: vi.fn(async () => {
        throw new Error('listing failed')
      }),
    })
    const registry = build(p)
    const res = await registry.get('bdy::cp')!.handler({ from: 'a', to: 'fresh' }, ctx)
    expect(res.isError).toBe(true)
    expect(text(res)).not.toContain('__waw_tool_confirm_required__')
    expect(text(res)).toContain('waw-tools 原生运行时')
    expect(p.cp).not.toHaveBeenCalled()
  })
})

describe('bdyConfirmGate', () => {
  it('ignores non-bdy tools and returns undefined for ready safe/approved calls', async () => {
    const p = port()
    expect(await bdyConfirmGate('fs::read_file', {}, ctx)).toBeUndefined()
    expect(await bdyConfirmGate('bdy::ls', {}, ctx, p)).toBeUndefined()
    expect(await bdyConfirmGate('bdy::rm', { path: 'a' }, approved, p)).toBeUndefined()
    expect(
      await bdyConfirmGate('bdy::cp', { from: 'a', to: 'b', space: 'home' }, approved, p),
    ).toBeUndefined()
  })

  it('blocks unwired or unavailable ports', async () => {
    const unwired = await bdyConfirmGate('bdy::ls', {}, ctx)
    expect(unwired?.isError).toBe(true)
    expect(text(unwired!)).toContain('未接线 bdy-core')

    const missing = await bdyConfirmGate(
      'bdy::rm',
      { path: 'a' },
      ctx,
      port({ available: () => false }),
    )
    expect(missing?.isError).toBe(true)
    expect(text(missing!)).toContain('bdy-core not built')
  })
})

describe('netdiskErrorText', () => {
  it('turns login and timeout refusals into actionable instructions', () => {
    expect(netdiskErrorText('bdy::ls', 'waiting for netdisk credentials')).toContain(
      '设置 → 百度网盘',
    )
    expect(netdiskErrorText('bdy::search', 'netdisk credentials expired')).toContain('重新扫码登录')
    expect(
      netdiskErrorText('bdy::mkdir', 'netdisk request timeout: context deadline exceeded'),
    ).toContain('未确认是否已生效')
    expect(netdiskErrorText('bdy::rm', 'cmd space path must be under /apps/baiduyunStorage')).toBe(
      'bdy::rm：cmd space path must be under /apps/baiduyunStorage',
    )
  })

  it('leaves an unrecognised message alone', () => {
    expect(netdiskErrorText('bdy::ls', 'boom')).toBe('bdy::ls：boom')
  })
})
