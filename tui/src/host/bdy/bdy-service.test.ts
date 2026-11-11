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
