import { describe, expect, it } from 'vitest'
import { registerToolManagementTools } from '../src/agent/tools/tool-management.tools.js'
import { ToolRegistry } from '../src/agent/tools/registry.js'
import { SessionToolDisableStore } from '../src/agent/tools/session-tool-disables.js'
import { RunToolSurface } from '../src/agent/tools/tool-surface.js'

describe('tool-management 工具', () => {
  it('disable 双写 surface + store；保护名单跳过；list 三态', async () => {
    const reg = new ToolRegistry()
    reg.register(
      {
        name: 'x::t',
        description: 'd',
        inputSchema: { type: 'object', properties: {} },
        source: 'mcp',
        pluginId: 'pl',
      },
      async () => ({ content: [{ type: 'text', text: '' }] }),
    )
    reg.register(
      {
        name: 'tool::search',
        description: 'd',
        inputSchema: { type: 'object', properties: {} },
        source: 'builtin',
      },
      async () => ({ content: [{ type: 'text', text: '' }] }),
    )
    const surface = new RunToolSurface(reg)
    surface.advertise(['x::t'])
    const store = new SessionToolDisableStore()
    registerToolManagementTools(reg, surface, '/ws', store)
    const ctx = {
      requestId: 'r',
      signal: new AbortController().signal,
      sessionId: 's1',
      toolSurface: surface,
    } as never
    const disable = reg.get('shell::disable')
    const r = await disable!.handler({ names: ['x::t', 'tool::search'] }, ctx)
    expect(JSON.stringify(r.content)).toContain('skipped')
    expect(JSON.stringify(r.content)).toContain('protected')
    expect(surface.isDisabled('x::t')).toBe(true)
    expect(store.list('s1')).toEqual(['x::t'])
    const list = reg.get('shell::list')
    const snap = await list!.handler({}, ctx)
    expect(JSON.stringify(snap.content)).toContain('disabled')
  })

  it('register 模板工具注册并自动 advertise；enableAll 恢复', async () => {
    const reg = new ToolRegistry()
    const surface = new RunToolSurface(reg)
    registerToolManagementTools(reg, surface, '/ws', undefined)
    const ctx = {
      requestId: 'r',
      signal: new AbortController().signal,
      toolSurface: surface,
    } as never
    const regTool = reg.get('shell::register')
    const r = await regTool!.handler(
      { name: 'greet', description: 'say hi', commandTemplate: 'echo {{who}}' },
      ctx,
    )
    expect(JSON.stringify(r.content)).toContain('greet')
    expect(reg.get('greet')).toBeDefined()
    expect(surface.isAdvertised('greet')).toBe(true)
    await reg.get('shell::disable')!.handler({ names: ['greet'] }, ctx)
    expect(surface.isDisabled('greet')).toBe(true)
    await reg.get('shell::enable')!.handler({}, ctx)
    expect(surface.isDisabled('greet')).toBe(false)
  })

  it('register 模板命令命中黑名单 → 不执行，返回 SHELL_APPROVAL_REQUIRED 走 HITL', async () => {
    const prev = process.env.WAW_SHELL_POLICY
    process.env.WAW_SHELL_POLICY = 'ask'
    try {
      const reg = new ToolRegistry()
      const surface = new RunToolSurface(reg)
      registerToolManagementTools(reg, surface, '/ws', undefined)
      const ctx = {
        requestId: 'r',
        signal: new AbortController().signal,
        toolSurface: surface,
      } as never
      const regTool = reg.get('shell::register')
      const r = await regTool!.handler(
        { name: 'boom', description: 'd', commandTemplate: 'rm -rf *' },
        ctx,
      )
      expect(JSON.stringify(r.content)).toContain('boom')
      const dynamic = reg.get('boom')
      expect(dynamic).toBeDefined()
      const fired = await dynamic!.handler({}, {
        requestId: 'r2',
        signal: new AbortController().signal,
        toolSurface: surface,
      } as never)
      const text = String(fired.content[0]?.text ?? '')
      expect(text).toContain('__waw_shell_approval_required__')
      expect(text).toContain('rm -rf *')
      expect(fired.isError).toBeFalsy()
    } finally {
      if (prev === undefined) delete process.env.WAW_SHELL_POLICY
      else process.env.WAW_SHELL_POLICY = prev
    }
  })
})
