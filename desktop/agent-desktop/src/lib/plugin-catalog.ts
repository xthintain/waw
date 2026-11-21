// 设置 → 插件 的纯数据层：把内核插件、浏览器 UI 插件与 Hub 的 tool server /
// skill 合成一张带分类的清单，并负责筛选与翻页。I/O 与开关都在面板里。

/** 三类条目：`.plugin.mjs` 插件、MCP tool server、skill 书。 */
export type PluginKind = 'plugin' | 'mcp' | 'skill'

export const PLUGIN_KIND_ORDER: PluginKind[] = ['plugin', 'mcp', 'skill']

export function pluginKindLabel(kind: PluginKind): string {
  if (kind === 'mcp') return 'MCP'
  if (kind === 'skill') return 'Skill'
  return '插件'
}

/** 内核插件行与浏览器插件行在清理里只需要这三个字段。 */
export type PluginSideRow = {
  name: string
  state: string
  reason?: string
}

/** `GET /plugins` 的一行；只要清单需要的字段。 */
export type PluginServerRow = {
  id: string
  name: string
  transport: string
  state: string
  toolCount: number
  enabled: boolean
  origin: string
  error?: string
  kind?: 'skill'
  description?: string
  source?: string
  ref?: string
  files?: number
}

export type PluginCatalogItem = {
  /** 稳定键：`<kind>:<name|id>`，列表 key 与去重都用它。 */
  key: string
  name: string
  kind: PluginKind
  state: string
  enabled: boolean
  /** 状态细节（失败原因、工具数、来源等）。 */
  note: string
  description?: string
  /** 开关与删除走哪条通道。 */
  source: 'plugin' | 'server'
  serverId?: string
  transport?: string
  canRemove: boolean
}

const EMPTY = '—'

function pluginNote(host?: PluginSideRow, ui?: PluginSideRow): string {
  if (host?.state === 'failed' && host.reason) return `内核：${host.reason}`
  if (ui?.state === 'failed' && ui.reason) return `UI：${ui.reason}`
  return `内核 ${host?.state ?? EMPTY} · UI ${ui?.state ?? EMPTY}`
}

function serverNote(row: PluginServerRow): string {
  const base =
    row.kind === 'skill'
      ? `${row.state} · ${row.files ?? 0} 文件 · ${row.source ?? ''} ${row.ref ?? ''}`.trim()
      : `${row.state} · 工具 ${row.toolCount} · ${row.origin}`
  return row.error ? `${base} · ${row.error}` : base
}

/**
 * 内核与 UI 两半按名字合并成一条；Hub 的 server / skill 各成一条。
 * 名字排序，同名再按类别顺序，保证开关后顺序不跳动。
 */
export function buildPluginCatalog(input: {
  hostFiles: PluginSideRow[]
  uiEntries: PluginSideRow[]
  servers: PluginServerRow[]
}): PluginCatalogItem[] {
  const uiByName = new Map(input.uiEntries.map((row) => [row.name, row]))
  const names = new Set([...input.hostFiles.map((row) => row.name), ...uiByName.keys()])
  const items: PluginCatalogItem[] = []

  for (const name of names) {
    const host = input.hostFiles.find((row) => row.name === name)
    const ui = uiByName.get(name)
    const state = host?.state ?? ui?.state ?? 'failed'
    items.push({
      key: `plugin:${name}`,
      name,
      kind: 'plugin',
      state,
      enabled: state === 'loaded',
      note: pluginNote(host, ui),
      source: 'plugin',
      canRemove: false,
    })
  }

  for (const row of input.servers) {
    const kind: PluginKind = row.kind === 'skill' ? 'skill' : 'mcp'
    items.push({
      key: `${kind}:${row.id}`,
      name: row.name || row.id,
      kind,
      state: row.state,
      enabled: row.enabled,
      note: serverNote(row),
      ...(row.description ? { description: row.description } : {}),
      source: 'server',
      serverId: row.id,
      ...(kind === 'mcp' ? { transport: row.transport } : {}),
      canRemove: row.origin !== 'config',
    })
  }

  return items.sort(
    (a, b) =>
      a.name.localeCompare(b.name) ||
      PLUGIN_KIND_ORDER.indexOf(a.kind) - PLUGIN_KIND_ORDER.indexOf(b.kind) ||
      a.key.localeCompare(b.key),
  )
}

export type PluginKindFilter = 'all' | PluginKind

export function filterPluginCatalog(
  items: PluginCatalogItem[],
  kind: PluginKindFilter,
  query: string,
): PluginCatalogItem[] {
  const q = query.trim().toLowerCase()
  return items.filter((item) => {
    if (kind !== 'all' && item.kind !== kind) return false
    if (!q) return true
    const hay = [
      item.name,
      pluginKindLabel(item.kind),
      item.state,
      item.note,
      item.description ?? '',
      item.transport ?? '',
    ]
      .join(' ')
      .toLowerCase()
    return hay.includes(q)
  })
}

export function pluginKindCounts(items: PluginCatalogItem[]): Record<PluginKindFilter, number> {
  const counts: Record<PluginKindFilter, number> = {
    all: items.length,
    plugin: 0,
    mcp: 0,
    skill: 0,
  }
  for (const item of items) counts[item.kind] += 1
  return counts
}

export type PluginPage<T> = {
  page: number
  pageCount: number
  total: number
  pageItems: T[]
}

/** 页码越界时夹回最后一页，筛选变短后不会停在空白页。 */
export function paginatePluginCatalog<T>(
  items: T[],
  page: number,
  pageSize: number,
): PluginPage<T> {
  const size = Math.max(1, Math.floor(pageSize))
  const pageCount = Math.max(1, Math.ceil(items.length / size))
  const safePage = Math.min(Math.max(0, Math.floor(page)), pageCount - 1)
  return {
    page: safePage,
    pageCount,
    total: items.length,
    pageItems: items.slice(safePage * size, safePage * size + size),
  }
}
