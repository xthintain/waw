// RunToolSurface：内置始终可见；扩展需 advertise；catalog/search 不含 builtin。
import { describe, expect, it } from 'vitest'
import { ToolRegistry } from '../src/business/tools/surface/tool-registry'
import { RunToolSurface, isBuiltinToolDef } from '../src/business/tools/surface/run-tool-surface'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from '../src/business/tools/surface/builtin-ids'

describe('RunToolSurface', () => {
  function setup() {
    const registry = new ToolRegistry()
    registry.register(
      {
        name: 'misc::echo',
        description: '内置回显',
        usage: '回显一段文本，用于自检。',
        inputSchema: { type: 'object', properties: {} },
        source: 'builtin',
        pluginId: BUILTIN_PLUGIN_ID,
        pluginName: BUILTIN_PLUGIN_NAME,
      },
      async () => ({ content: [{ type: 'text', text: 'ok' }] }),
    )
    registry.register(
      {
        name: 'ext_read',
        description: '读取外部资源的长说明文字用于测试截断行为是否正常工作',
        usage: '读取前先确认路径存在。',
        inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
        source: 'mcp',
        pluginId: 'p-ext',
        pluginName: 'ext-mcp',
      },
      async () => ({ content: [{ type: 'text', text: 'ok' }] }),
    )
    registry.register(
      {
        name: 'ext_write',
        description: '写入',
        inputSchema: { type: 'object', properties: {} },
        source: 'mcp',
        pluginId: 'p-ext',
        pluginName: 'ext-mcp',
      },
      async () => ({ content: [{ type: 'text', text: 'ok' }] }),
    )
    const usage = { getUseCount: (id: string) => (id === 'p-ext' ? 3 : 0) }
    const surface = new RunToolSurface(registry, usage)
    return { registry, surface }
  }

  it('isBuiltinToolDef 识别内置', () => {
    expect(
      isBuiltinToolDef({
        name: 'misc::echo',
        inputSchema: { type: 'object' },
        source: 'builtin',
      }),
    ).toBe(true)
  })

  it('开场 toOpenAiTools 仅内置', () => {
    const { surface } = setup()
    const names = surface.toOpenAiTools().map((t) => t.function.name)
    expect(names).toEqual(['misc::echo'])
  })

  it('tools[] 与 load 详情都带上工具自己的 usage', () => {
    const { surface } = setup()
    const echo = surface.toOpenAiTools().find((t) => t.function.name === 'misc::echo')
    expect(echo?.function.description).toBe('内置回显\n\n用法：回显一段文本，用于自检。')

    surface.advertise(['ext_read'])
    expect(surface.detailFor('ext_read')?.usage).toBe('读取前先确认路径存在。')
  })

  it('briefCatalog 不含 builtin 且按 usage', () => {
    const { surface } = setup()
    const cat = surface.briefCatalog(40)
    expect(cat.map((c) => c.name)).toEqual(['ext_read', 'ext_write'])
    expect(cat.every((c) => c.name !== 'misc::echo')).toBe(true)
  })

  it('advertise 后扩展工具进入 tools[]', () => {
    const { surface } = setup()
    surface.advertise(['ext_read'])
    const names = surface.toOpenAiTools().map((t) => t.function.name)
    expect(names).toContain('misc::echo')
    expect(names).toContain('ext_read')
    expect(names).not.toContain('ext_write')
  })

  it('advertise 忽略 builtin 与未知名', () => {
    const { surface } = setup()
    expect(surface.advertise(['misc::echo', 'nope'])).toEqual([])
  })

  it('searchBriefs 可按关键词过滤', () => {
    const { surface } = setup()
    const hits = surface.searchBriefs('写入')
    expect(hits.map((h) => h.name)).toEqual(['ext_write'])
  })

  it('formatCatalogForPrompt 含目录说明且不含内置名', () => {
    const { surface } = setup()
    const text = surface.formatCatalogForPrompt()
    expect(text).toContain('tool::search')
    expect(text).toContain('ext_read')
    expect(text).not.toMatch(/`- `echo`/)
  })
})
