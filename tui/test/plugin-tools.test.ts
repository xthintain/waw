// Task 10 单测：plugin::* 生命周期工具（list/configure/reload/uninstall）与 plugin::import。
// hub 用轻量 fake 满足接口（Task 7 审查登记：Task 10 给 PluginHubService 补 remove/reloadOne/
// reloadAll/update —— 计划测试原文 fake 只有 unloadPlugin，与本任务定稿接口不符，改为 remove）。
import { describe, expect, it } from 'vitest'
import { registerPluginLifecycleTools } from '../src/agent/tools/plugin-lifecycle.tools.js'
import { registerImportPluginsTool } from '../src/agent/tools/plugin-import.tool.js'
import { ToolRegistry } from '../src/agent/tools/registry.js'

const entry = (over: Record<string, unknown> = {}) => ({
  id: 'a',
  name: 'demo',
  kind: 'mcp',
  config: {},
  status: 'installed',
  statusMessage: undefined,
  loaded: false,
  useCount: 0,
  toolCount: 0,
  tools: [],
  readonly: false,
  ...over,
})

describe('plugin::* 工具', () => {
  it('list/reload/uninstall 调 hub 并回 JSON；configure 空 id 报错', async () => {
    const reg = new ToolRegistry()
    const calls: string[] = []
    const hub = {
      list: () => [entry()],
      get: (id: string) => entry({ id }),
      remove: async (id: string) => {
        calls.push(`remove:${id}`)
      },
      importFromConfig: async () => ({
        detectedSource: 'claude',
        installed: [],
        skipped: [],
        errors: [],
      }),
      reloadOne: async (id: string) => entry({ id, status: 'connected' }),
      reloadAll: async () => [entry({ status: 'connected' })],
      update: async (id: string, patch: unknown) => {
        calls.push(`update:${id}:${JSON.stringify(patch)}`)
        return entry({ id })
      },
    } as never
    registerPluginLifecycleTools(reg, hub)
    const ctx = { requestId: 'r', signal: new AbortController().signal } as never
    const list = await reg.get('plugin::list')!.handler({}, ctx)
    expect(JSON.stringify(list.content)).toContain('demo')
    const cfg = await reg.get('plugin::configure')!.handler({ id: '' }, ctx)
    expect(cfg.isError).toBe(true)
    const cfgOk = await reg.get('plugin::configure')!.handler({ id: 'a', env: { K: 'v' } }, ctx)
    expect(JSON.stringify(cfgOk.content)).toContain('demo')
    expect(calls).toContain('update:a:{"config":{"env":{"K":"v"}}}')
    const reload = await reg.get('plugin::reload')!.handler({ id: 'a' }, ctx)
    expect(JSON.stringify(reload.content)).toContain('connected')
    const reloadAll = await reg.get('plugin::reload')!.handler({}, ctx)
    expect(JSON.stringify(reloadAll.content)).toContain('demo')
    const rm = await reg.get('plugin::uninstall')!.handler({ id: 'a' }, ctx)
    expect(JSON.stringify(rm.content)).toContain('removed')
    expect(calls).toContain('remove:a')
  })

  it('plugin::import 空 content 报错；正常内容调 hub.importFromConfig', async () => {
    const reg = new ToolRegistry()
    const calls: string[] = []
    const hub = {
      importFromConfig: async (body: unknown) => {
        calls.push(JSON.stringify(body))
        return {
          detectedSource: 'claude',
          installed: [entry({ id: 'x', name: 'fs' })],
          skipped: [],
          errors: [],
        }
      },
    } as never
    registerImportPluginsTool(reg, hub)
    const ctx = { requestId: 'r', signal: new AbortController().signal } as never
    const empty = await reg.get('plugin::import')!.handler({ content: ' ' }, ctx)
    expect(empty.isError).toBe(true)
    const ok = await reg
      .get('plugin::import')!
      .handler({ content: '{"mcpServers":{"fs":{"command":"npx"}}}' }, ctx)
    expect(JSON.stringify(ok.content)).toContain('fs')
    expect(calls[0]).toContain('"source":"auto"')
  })
})
