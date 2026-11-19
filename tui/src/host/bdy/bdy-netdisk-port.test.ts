/**
 * The port adapter.
 *
 * It exists only to satisfy the agent layer's declaration without letting the
 * kernel import `host/`, so the property worth testing is that it adds NOTHING:
 * every method forwards its argument object unmodified (no path or space
 * rewriting) and the two capability answers come from the service.
 */
import { describe, expect, it, vi } from 'vitest'
import { bdyNetdiskPort } from './bdy-netdisk-port.js'
import type { BdyService } from './bdy-service.js'

function service(): { svc: BdyService; spies: Record<string, ReturnType<typeof vi.fn>> } {
  const spies = {
    available: vi.fn(() => true),
    unavailableReason: vi.fn(() => ''),
    netdiskLs: vi.fn(async (p: unknown) => ({ path: '/', entries: [], echoed: p })),
    netdiskSearch: vi.fn(async (p: unknown) => ({ path: '/', entries: [], echoed: p })),
    netdiskMkdir: vi.fn(async (p: unknown) => ({ created: '/', echoed: p })),
    netdiskRm: vi.fn(async (p: unknown) => ({ deleted: [], echoed: p })),
    netdiskCp: vi.fn(async (p: unknown) => ({ echoed: p })),
    netdiskMv: vi.fn(async (p: unknown) => ({ echoed: p })),
  }
  return { svc: spies as unknown as BdyService, spies }
}

describe('bdyNetdiskPort', () => {
  it('answers capability from the service', () => {
    const { svc, spies } = service()
    const port = bdyNetdiskPort(svc)
    expect(port.available()).toBe(true)
    expect(spies.available).toHaveBeenCalled()
    port.unavailableReason()
    expect(spies.unavailableReason).toHaveBeenCalled()
  })

  it('forwards every command verbatim', async () => {
    const { svc, spies } = service()
    const port = bdyNetdiskPort(svc)

    await port.ls({ path: 'logs', space: 'cmd' })
    expect(spies.netdiskLs).toHaveBeenCalledWith({ path: 'logs', space: 'cmd' })

    await port.search({ key: 'k', path: 'p' })
    expect(spies.netdiskSearch).toHaveBeenCalledWith({ key: 'k', path: 'p' })

    await port.mkdir({ path: 'x', parents: false })
    expect(spies.netdiskMkdir).toHaveBeenCalledWith({ path: 'x', parents: false })

    await port.rm({ paths: ['a'] })
    expect(spies.netdiskRm).toHaveBeenCalledWith({ paths: ['a'] })

    await port.cp({ from: 'a', to: 'b/' })
    expect(spies.netdiskCp).toHaveBeenCalledWith({ from: 'a', to: 'b/' })

    await port.mv({ from: 'a', to: 'b' })
    expect(spies.netdiskMv).toHaveBeenCalledWith({ from: 'a', to: 'b' })
  })
})
