// slash registry：补全构建器 / 资源匹配 / 运行时角标 / 子命令判定。
import { describe, expect, it } from 'vitest'
import {
  atPathSuggestions,
  findDollarPanelCommand,
  findResourceByName,
  isGoalSubcommand,
  isPlanSubcommand,
  resourceRuntimeLabel,
  toDollarResourceSuggestItems,
  toSuggestItems,
} from '../src/lib/slash/registry'
import type { SlashResourceItem } from '../src/lib/slash/types'

const res = (
  over: Partial<SlashResourceItem> & { id: string; name: string; kind: SlashResourceItem['kind'] },
): SlashResourceItem => over

describe('toSuggestItems', () => {
  it('$ 前缀恒为空（资源走 toDollarResourceSuggestItems）', () => {
    expect(toSuggestItems('$', '')).toEqual([])
  })

  it('空查询列出全部内置命令；前缀过滤按 name/alias', () => {
    const all = toSuggestItems('/', '')
    expect(all.length).toBeGreaterThanOrEqual(6)
    expect(all.map((i) => i.label)).toContain('/workflow')
    const q = toSuggestItems('/', 'goa')
    expect(q.map((i) => i.label)).toEqual(['/goal'])
    expect(toSuggestItems('/', 'zzz')).toEqual([])
  })

  it('argsRequired 的命令 insertText 追加尾随空格，否则不追加', () => {
    const items = toSuggestItems('/', '')
    const btw = items.find((i) => i.label === '/btw')!
    const goal = items.find((i) => i.label === '/goal')!
    expect(btw.insertText).toBe('/btw ')
    expect(goal.insertText).toBe('/goal')
    expect(btw.implemented).toBe(true)
  })
})

describe('findResourceByName / 子命令判定', () => {
  const rs = [
    res({ id: 's1', name: 'deploy', kind: 'skill' }),
    res({ id: 's2', name: 'deploy-v2', kind: 'skill' }),
    res({ id: 'm1', name: 'review', kind: 'mcp' }),
  ]

  it('精确匹配优先；前缀唯一时回退；前缀多命中或无命中返回 undefined', () => {
    expect(findResourceByName(rs, 'deploy')!.id).toBe('s1')
    expect(findResourceByName(rs, 'DEPLOY')!.id).toBe('s1')
    expect(findResourceByName(rs, 'dep')).toBeUndefined() // deploy/deploy-v2 双命中，不猜
    // 前缀唯一时回退；前缀多命中（deploy / deploy-v2）不猜
    expect(findResourceByName(rs, 'deploy-')!.id).toBe('s2')
    expect(findResourceByName(rs, 'depl')).toBeUndefined()
    expect(findResourceByName(rs, 'nothing')).toBeUndefined()
  })

  it('goal/plan 子命令判定（大小写不敏感）', () => {
    expect(isGoalSubcommand('pause')).toBe(true)
    expect(isGoalSubcommand('CLEAR')).toBe(true)
    expect(isGoalSubcommand('run')).toBe(false)
    expect(isPlanSubcommand('status')).toBe(true)
    expect(isPlanSubcommand('list')).toBe(false)
  })
})

describe('resourceRuntimeLabel', () => {
  it('hook → 始终启用；readonly 或内置 → 常驻', () => {
    expect(resourceRuntimeLabel(res({ id: 'h1', name: 'hh', kind: 'hook' }))).toBe(' · 始终启用')
    expect(resourceRuntimeLabel(res({ id: 'x', name: 'ro', kind: 'skill', readonly: true }))).toBe(
      ' · 常驻',
    )
    expect(resourceRuntimeLabel(res({ id: 'hub:builtin', name: 'bi', kind: 'plugin' }))).toBe(
      ' · 常驻',
    )
  })

  it('MCP 按 status/loaded 展示连接态', () => {
    expect(resourceRuntimeLabel(res({ id: 'm1', name: 'a', kind: 'mcp', status: 'error' }))).toBe(
      ' · 连接失败',
    )
    expect(
      resourceRuntimeLabel(res({ id: 'm2', name: 'b', kind: 'mcp', status: 'connected' })),
    ).toBe(' · 已连接')
    expect(resourceRuntimeLabel(res({ id: 'm3', name: 'c', kind: 'mcp', loaded: true }))).toBe(
      ' · 已连接',
    )
    expect(resourceRuntimeLabel(res({ id: 'm4', name: 'd', kind: 'mcp' }))).toBe(' · 未连接')
  })

  it('普通 skill/plugin 不加角标', () => {
    expect(resourceRuntimeLabel(res({ id: 's1', name: 's', kind: 'skill' }))).toBe('')
    expect(resourceRuntimeLabel(res({ id: 'p1', name: 'p', kind: 'plugin' }))).toBe('')
  })
})

describe('toDollarResourceSuggestItems', () => {
  const rs = [
    res({ id: 'a', name: 'deploy', kind: 'skill', description: '部署脚本' }),
    res({ id: 'b', name: 'k8s', kind: 'skill' }),
    res({ id: 'c', name: 'gitlab', kind: 'mcp', status: 'connected', description: 'git 仓库' }),
  ]

  it('名称前缀命中排在包含命中之前，其次按 kind/名称排序', () => {
    const items = toDollarResourceSuggestItems('de', rs)
    expect(items[0]?.label).toBe('$deploy')
    const all = toDollarResourceSuggestItems('', rs)
    const labels = all.filter(
      (i) => i.id.startsWith('$a') || i.id.startsWith('$b') || i.id.startsWith('$c'),
    )
    expect(labels.map((i) => i.label).sort()).toEqual(['$deploy', '$gitlab', '$k8s'])
  })

  it('描述包含查询也能命中', () => {
    const items = toDollarResourceSuggestItems('仓库', rs)
    expect(items.some((i) => i.label === '$gitlab')).toBe(true)
  })

  it('角标拼进 description（Skill/MCP + 连接态）', () => {
    const items = toDollarResourceSuggestItems('gitlab', rs)
    expect(items[0]?.description).toContain('MCP')
    expect(items[0]?.description).toContain('已连接')
    expect(items[0]?.description).toContain('git 仓库')
  })

  it('空查询附带三个面板项', () => {
    const items = toDollarResourceSuggestItems('', rs)
    const panels = items.filter((i) => i.id.startsWith('$panel:'))
    expect(panels.map((p) => p.label).sort()).toEqual(['$mcps', '$plugins', '$skills'])
  })

  it('查询命中面板名时附带面板项；Hub 同名资源精确占位时面板项让位', () => {
    const withPanelName = toDollarResourceSuggestItems('skil', rs)
    expect(withPanelName.some((i) => i.id === '$panel:skill')).toBe(true)
    const clash = toDollarResourceSuggestItems('skills', [
      res({ id: 'h1', name: 'skills', kind: 'plugin' }),
    ])
    expect(clash.some((i) => i.id === '$panel:skill')).toBe(false)
    expect(clash.some((i) => i.label === '$skills')).toBe(true)
  })

  it('findDollarPanelCommand 名称/别名命中', () => {
    expect(findDollarPanelCommand('skills')?.tab).toBe('skill')
    expect(findDollarPanelCommand('SKILL')?.tab).toBe('skill')
    expect(findDollarPanelCommand('nope')).toBeUndefined()
  })
})

describe('atPathSuggestions', () => {
  it('空查询返回全部种子；目录/文件描述区分', () => {
    const all = atPathSuggestions('')
    expect(all.length).toBe(8)
    expect(all.find((i) => i.label === '@src/')?.description).toBe('文件夹')
    expect(all.find((i) => i.label === '@README.md')?.description).toBe('文件')
  })

  it('按子串过滤（includes 或 startsWith 均命中）', () => {
    const docs = atPathSuggestions('doc')
    expect(docs.map((i) => i.label)).toContain('@docs/')
    const src = atPathSuggestions('src')
    expect(src.map((i) => i.label)).toContain('@src/')
    expect(src.map((i) => i.label)).toContain('@web/src/')
    expect(atPathSuggestions('zzz')).toEqual([])
  })
})
