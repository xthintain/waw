import { describe, expect, it, vi } from 'vitest'
import { ToolRegistry } from '../src/business/tools/surface/tool-registry'
import { registerBdyNetdiskTools } from '../src/business/tools/builtin/bdy-netdisk.tools'
import type { BdyCoreService } from '../src/business/bdy/bdy-core.service'

const ctx = { requestId: 'r1', signal: new AbortController().signal }

function setup(call: BdyCoreService['call']) {
  const registry = new ToolRegistry()
  registerBdyNetdiskTools(registry, { call } as BdyCoreService)
  return registry
}

describe('bdy netdisk tools', () => {
  it('ls 走 netdisk.ls 并默认 cmd 空间', async () => {
    const call = vi.fn(async () => ({
      ok: true,
      result: { path: '/apps/baiduyunStorage', entries: [] },
    }))
    const registry = setup(call)
    const r = await registry.get('bdy::ls')!.handler({ path: 'logs' }, ctx)
    expect(call).toHaveBeenCalledWith(
      'netdisk.ls',
      { path: 'logs', space: undefined },
      { requestId: 'r1', timeoutMs: 60_000 },
    )
    expect(r.isError).toBeFalsy()
    expect(r.content[0]).toMatchObject({ type: 'text' })
  })

  it('search 缺 key 仍把参数交给 RPC（Go 侧校验）', async () => {
    const call = vi.fn(async () => ({ ok: false, error: 'key is required' }))
    const registry = setup(call)
    const r = await registry.get('bdy::search')!.handler({}, ctx)
    expect(r.isError).toBe(true)
    expect(String((r.content[0] as { text: string }).text)).toContain('key is required')
  })

  it('cp/mv/rm/mkdir 映射到对应 RPC', async () => {
    const call = vi.fn(async (method: string) => ({ ok: true, result: { method } }))
    const registry = setup(call)
    await registry.get('bdy::mkdir')!.handler({ path: 'a/b' }, ctx)
    await registry.get('bdy::rm')!.handler({ path: 'a/b' }, ctx)
    await registry.get('bdy::cp')!.handler({ from: 'a', to: 'b/' }, ctx)
    await registry.get('bdy::mv')!.handler({ from: 'a', to: 'c' }, ctx)
    expect(call.mock.calls.map((c) => c[0])).toEqual([
      'netdisk.mkdir',
      'netdisk.rm',
      'netdisk.cp',
      'netdisk.mv',
    ])
  })

  it('无 bdy-core 时返回错误', async () => {
    const registry = new ToolRegistry()
    registerBdyNetdiskTools(registry)
    const r = await registry.get('bdy::ls')!.handler({}, ctx)
    expect(r.isError).toBe(true)
  })
})
