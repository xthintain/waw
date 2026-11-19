import { describe, expect, it, vi } from 'vitest'
import { BdyService } from './bdy-service.js'
import type { BdyCore } from './bdy-core.js'

function coreWith(call: (method: string, params: unknown, opts: unknown) => Promise<unknown>) {
  const spy = vi.fn(call)
  return { core: { call: spy } as unknown as BdyCore, spy }
}

describe('BdyService.init', () => {
  it('mounts the tree through tree.init with the mutate budget', async () => {
    const { core, spy } = coreWith(async () => ({
      dir: '/w/.bdynd',
      origin: 'git_import',
      imported: 7,
      backupOnce: true,
    }))
    const service = new BdyService(core)

    const result = await service.init('/w')
    expect(result).toMatchObject({ dir: '/w/.bdynd', imported: 7 })
    expect(spy).toHaveBeenCalledWith('tree.init', { root: '/w' }, { timeoutMs: 600_000 })
  })

  it('forwards a custom remote root only when one is given', async () => {
    const { core, spy } = coreWith(async () => ({ dir: '/w/.bdynd' }))
    const service = new BdyService(core)

    await service.init('/w', 'apps/项目')
    expect(spy).toHaveBeenCalledWith(
      'tree.init',
      { root: '/w', remoteRoot: 'apps/项目' },
      { timeoutMs: 600_000 },
    )
  })
})

/**
 * The netdisk command wrappers.
 *
 * These pin the RPC name, the exact params and the budget, because the other
 * half of every one of them is a Go struct tag: a rename on either side is
 * invisible to the compiler and would fail only against a real netdisk.
 */
describe('BdyService netdisk commands', () => {
  it('sends only the keys the caller named (omitempty on the Go side)', async () => {
    const { core, spy } = coreWith(async () => ({ path: '/apps/baiduyunStorage', entries: [] }))
    const service = new BdyService(core)

    await service.netdiskLs({})
    expect(spy).toHaveBeenLastCalledWith('netdisk.ls', {}, { timeoutMs: 20_000 })

    await service.netdiskLs({ path: 'logs', space: 'cmd' })
    expect(spy).toHaveBeenLastCalledWith(
      'netdisk.ls',
      { path: 'logs', space: 'cmd' },
      { timeoutMs: 20_000 },
    )
  })

  it('searches with the key it was given', async () => {
    const { core, spy } = coreWith(async () => ({ path: '/', key: 'a', entries: [] }))
    const service = new BdyService(core)
    await service.netdiskSearch({ key: 'report', path: 'docs' })
    expect(spy).toHaveBeenLastCalledWith(
      'netdisk.search',
      { key: 'report', path: 'docs' },
      { timeoutMs: 20_000 },
    )
  })

  it('gives mutations the longer budget and never recycles the child', async () => {
    const { core, spy } = coreWith(async () => ({ created: '/apps/x' }))
    const service = new BdyService(core)

    await service.netdiskMkdir({ path: 'x' })
    expect(spy).toHaveBeenLastCalledWith(
      'netdisk.mkdir',
      { path: 'x' },
      // No `recycleOnTimeout`: the same child may be mid-snapshot.
      { timeoutMs: 60_000 },
    )

    await service.netdiskRm({ paths: ['a', 'b'], space: 'home' })
    expect(spy).toHaveBeenLastCalledWith(
      'netdisk.rm',
      { paths: ['a', 'b'], space: 'home' },
      { timeoutMs: 60_000 },
    )

    await service.netdiskCp({ from: 'a', to: 'b/' })
    expect(spy).toHaveBeenLastCalledWith(
      'netdisk.cp',
      { from: 'a', to: 'b/' },
      { timeoutMs: 60_000 },
    )

    await service.netdiskMv({ from: 'a', to: 'b' })
    expect(spy).toHaveBeenLastCalledWith(
      'netdisk.mv',
      { from: 'a', to: 'b' },
      { timeoutMs: 60_000 },
    )
  })

  it('keeps a single-path rm a single-element payload', async () => {
    const { core, spy } = coreWith(async () => ({ deleted: ['/apps/x'] }))
    const service = new BdyService(core)
    await service.netdiskRm({ path: 'x' })
    expect(spy).toHaveBeenLastCalledWith('netdisk.rm', { path: 'x' }, { timeoutMs: 60_000 })
  })
})
