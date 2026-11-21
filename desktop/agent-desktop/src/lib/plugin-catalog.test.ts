import { describe, expect, it } from 'vitest'
import {
  buildPluginCatalog,
  filterPluginCatalog,
  paginatePluginCatalog,
  pluginKindCounts,
  type PluginServerRow,
} from './plugin-catalog'

function server(overrides: Partial<PluginServerRow> = {}): PluginServerRow {
  return {
    id: 'srv-1',
    name: 'files',
    transport: 'stdio',
    state: 'active',
    toolCount: 3,
    enabled: true,
    origin: 'config',
    ...overrides,
  }
}

describe('buildPluginCatalog', () => {
  it('merges the kernel and UI halves of one plugin into a single row', () => {
    const items = buildPluginCatalog({
      hostFiles: [{ name: 'wallpaper', state: 'loaded' }],
      uiEntries: [{ name: 'wallpaper', state: 'loaded' }],
      servers: [],
    })
    expect(items).toEqual([
      {
        key: 'plugin:wallpaper',
        name: 'wallpaper',
        kind: 'plugin',
        state: 'loaded',
        enabled: true,
        note: '内核 loaded · UI loaded',
        source: 'plugin',
        canRemove: false,
      },
    ])
  })

  it('keeps a UI-only plugin and reports the missing kernel half', () => {
    const [item] = buildPluginCatalog({
      hostFiles: [],
      uiEntries: [{ name: 'demo', state: 'failed', reason: 'boom' }],
      servers: [],
    })
    expect(item.state).toBe('failed')
    expect(item.note).toBe('UI：boom')
    expect(item.enabled).toBe(false)
  })

  it('classifies tool servers as MCP and skill books as skill', () => {
    const items = buildPluginCatalog({
      hostFiles: [],
      uiEntries: [],
      servers: [
        server(),
        server({
          id: 'sk-1',
          name: 'waw-tools',
          kind: 'skill',
          transport: 'file',
          state: 'installed',
          origin: 'skill',
          files: 4,
          source: 'github',
          ref: 'main',
          description: '工具怎么用',
          toolCount: 0,
        }),
      ],
    })
    const mcp = items.find((item) => item.kind === 'mcp')
    const skill = items.find((item) => item.kind === 'skill')
    expect(mcp?.note).toBe('active · 工具 3 · config')
    expect(mcp?.canRemove).toBe(false)
    expect(skill?.note).toBe('installed · 4 文件 · github main')
    expect(skill?.description).toBe('工具怎么用')
    expect(skill?.canRemove).toBe(true)
  })

  it('appends a server error to its note and sorts by name', () => {
    const items = buildPluginCatalog({
      hostFiles: [{ name: 'zeta', state: 'disabled' }],
      uiEntries: [],
      servers: [server({ name: 'alpha', origin: 'user', error: 'spawn failed' })],
    })
    expect(items.map((item) => item.name)).toEqual(['alpha', 'zeta'])
    expect(items[0].note).toBe('active · 工具 3 · user · spawn failed')
    expect(items[0].canRemove).toBe(true)
  })
})

describe('filterPluginCatalog', () => {
  const items = buildPluginCatalog({
    hostFiles: [{ name: 'wallpaper', state: 'loaded' }],
    uiEntries: [],
    servers: [
      server({ name: 'files' }),
      server({ id: 'sk-1', name: 'waw-tools', kind: 'skill', transport: 'file' }),
    ],
  })

  it('filters by kind and counts each bucket', () => {
    expect(filterPluginCatalog(items, 'mcp', '').map((item) => item.name)).toEqual(['files'])
    expect(filterPluginCatalog(items, 'skill', '').map((item) => item.name)).toEqual(['waw-tools'])
    expect(pluginKindCounts(items)).toEqual({ all: 3, plugin: 1, mcp: 1, skill: 1 })
  })

  it('searches name, kind label, state and note case-insensitively', () => {
    expect(filterPluginCatalog(items, 'all', 'WALL')).toHaveLength(1)
    expect(filterPluginCatalog(items, 'all', 'skill')).toHaveLength(1)
    expect(filterPluginCatalog(items, 'all', '工具 3')).toHaveLength(1)
    expect(filterPluginCatalog(items, 'all', 'nothing')).toEqual([])
  })
})

describe('paginatePluginCatalog', () => {
  const items = Array.from({ length: 25 }, (_, index) => index)

  it('slices pages and clamps an out-of-range page', () => {
    const first = paginatePluginCatalog(items, 0, 10)
    expect(first.pageItems).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
    expect(first.pageCount).toBe(3)
    const last = paginatePluginCatalog(items, 99, 10)
    expect(last.page).toBe(2)
    expect(last.pageItems).toEqual([20, 21, 22, 23, 24])
  })

  it('reports one empty page for an empty list', () => {
    expect(paginatePluginCatalog([], 4, 10)).toEqual({
      page: 0,
      pageCount: 1,
      total: 0,
      pageItems: [],
    })
  })
})
