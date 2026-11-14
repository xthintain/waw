// 运行时冒烟：真实 plugin-hub bootstrap 后 list 能看到两个 hook 插件，且不注册任何工具
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PluginHubService } from '../src/business/plugin-hub/plugin-hub.service'
import { ToolRegistry } from '../src/business/tools/surface/tool-registry'
import {
  HOOK_LINE_COUNT_GUARD_ID,
  HOOK_SYNTAX_GUARD_ID,
} from '../src/business/hooks/code-guard-hooks'

describe('hook 内置插件运行时冒烟', () => {
  it('bootstrap 后 list 含两个 hook，且无任何工具注册到 hub:builtin 之外', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'waw-hook-smoke-'))
    process.env.PLUGIN_HUB_STORE_PATH = join(dir, 'hub.json')
    process.env.PLUGIN_INSTALL_ROOT = join(dir, 'plugins')
    process.env.PLUGIN_SLOT_STORE_PATH = join(dir, 'slots.json')
    process.env.PLUGIN_SLOT_REFRESH_MS = '0'
    process.env.PLUGIN_LOAD_RETRY_MS = '0'
    try {
      const registry = new ToolRegistry()
      const hub = new PluginHubService(registry)
      await hub.bootstrap([])
      const list = hub.list()
      const hookEntries = list.filter((e) => e.kind === 'hook')
      expect(hookEntries.map((e) => e.id).sort()).toEqual(
        [HOOK_SYNTAX_GUARD_ID, HOOK_LINE_COUNT_GUARD_ID].sort(),
      )
      for (const e of hookEntries) {
        expect(e.toolCount).toBe(0)
        expect(e.tools).toHaveLength(0)
        expect(e.readonly).toBe(true)
      }
      // hook 插件 id 不作为任何工具的 pluginId 出现 → 不会作为内置工具展示
      const allTools = registry.list()
      expect(allTools.some((t) => t.pluginId === HOOK_SYNTAX_GUARD_ID)).toBe(false)
      expect(allTools.some((t) => t.pluginId === HOOK_LINE_COUNT_GUARD_ID)).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
      delete process.env.PLUGIN_HUB_STORE_PATH
      delete process.env.PLUGIN_INSTALL_ROOT
      delete process.env.PLUGIN_SLOT_STORE_PATH
    }
  })
})
