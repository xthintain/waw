import { describe, expect, it } from 'vitest'
import { ToolExecutor } from '../src/agent/tools/executor.js'
import { ToolRegistry } from '../src/agent/tools/registry.js'
import { RunToolSurface } from '../src/agent/tools/tool-surface.js'
import { layerLogger } from '../src/logging/index.js'

const log = layerLogger('test', 'test', 'basic')

describe('ToolExecutor 广告门', () => {
  it('surface isDisabled 的工具拒绝调用（isError）', async () => {
    const reg = new ToolRegistry()
    reg.register(
      {
        name: 'x::t',
        description: 'd',
        inputSchema: { type: 'object', properties: {} },
        source: 'builtin',
      },
      async () => ({ content: [{ type: 'text', text: 'ok' }] }),
    )
    const surface = new RunToolSurface(reg)
    surface.disable('x::t')
    const exec = new ToolExecutor(reg, log)
    const r = await exec.call(
      'x::t',
      {},
      { requestId: 'r1', signal: new AbortController().signal, toolSurface: surface },
    )
    expect(r.isError).toBe(true)
    expect(String((r.content[0] as { text: string }).text)).toContain('disabled')
  })

  it('未注册工具 lookupAfterEnsure：ensure 抛出则 not found；成功拉起后调用', async () => {
    const reg = new ToolRegistry()
    reg.register(
      {
        name: 'p::t',
        description: 'd',
        inputSchema: { type: 'object', properties: {} },
        source: 'mcp',
        pluginId: 'pl',
      },
      async () => ({ content: [{ type: 'text', text: 'live' }] }),
    )
    let ensured = 0
    const exec = new ToolExecutor(reg, log, {
      ensureToolAvailable: async (name) => {
        ensured++
        if (name === 'p::missing') throw new Error('no')
      },
      noteExternalCallStart: () => {},
      noteExternalCallEnd: () => {},
      recordToolUse: (id?: string) => {
        expect(id).toBe('pl')
      },
    })
    const ctx = { requestId: 'r1', signal: new AbortController().signal }
    const missing = await exec.call('p::missing', {}, ctx)
    expect(missing.isError).toBe(true)
    expect(ensured).toBe(1)
    const ok = await exec.call('p::t', {}, ctx)
    expect(ok.content[0]).toEqual({ type: 'text', text: 'live' })
  })
})
