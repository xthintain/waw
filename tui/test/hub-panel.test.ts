// Hub 面板纯逻辑测试：assembleEntries / buildHubRows / routeHubKey / actionReceipt /
// wrapSelection / parseConfigureDraft（TDD 核心，不与 Ink 耦合）。
import { describe, expect, it } from 'vitest'
import type { PluginHubEntry, PluginHubStatus, ToolDefinition } from '@waw/shared-types'
import {
  actionReceipt,
  assembleEntries,
  buildHubRows,
  HUB_NARROW_COLUMNS,
  hubRowIndexOf,
  parseConfigureDraft,
  routeHubKey,
  wrapSelection,
  type HubAction,
  type HubPanelEntry,
} from '../src/state/hub-panel.js'
import { COLOR } from '../src/theme.js'

function hubEntry(over: Partial<PluginHubEntry> & { id: string; name: string }): PluginHubEntry {
  return {
    kind: 'mcp',
    status: 'installed' as PluginHubStatus,
    config: { command: 'npx', args: [] },
    toolCount: 0,
    tools: [],
    installedAt: '2026-09-09T00:00:00.000Z',
    updatedAt: '2026-09-09T00:00:00.000Z',
    ...over,
  }
}

function toolDef(over: Partial<ToolDefinition> & { name: string }): ToolDefinition {
  return {
    inputSchema: { type: 'object' as const, properties: {} },
    ...over,
  }
}

function rowText(row: ReturnType<typeof buildHubRows>[number]): string {
  return row.map((s) => s.text).join('')
}

const FIXTURE: PluginHubEntry[] = [
  hubEntry({
    id: 'hub:builtin',
    name: '内置工具',
    kind: 'plugin',
    status: 'connected',
    readonly: true,
    loaded: true,
    toolCount: 3,
  }),
  hubEntry({
    id: 'p1',
    name: 'filesystem',
    status: 'connected',
    loaded: true,
    toolCount: 2,
    useCount: 4,
  }),
  hubEntry({
    id: 'p2',
    name: 'legacy-fs',
    status: 'error',
    statusMessage: 'spawn ENOENT',
    toolCount: 1,
  }),
  hubEntry({ id: 'env:gh', name: 'github', status: 'installed', loaded: true, readonly: true }),
]
const TOOLS: ToolDefinition[] = [
  toolDef({
    name: 'fs::read_file',
    description: 'Read a file from disk and return its content',
    source: 'mcp',
    pluginId: 'p1',
    pluginName: 'filesystem',
  }),
  toolDef({ name: 'shell::exec', source: 'builtin' }),
  toolDef({ name: 'fs::write_file', source: 'mcp', pluginId: 'p1', pluginName: 'filesystem' }),
  toolDef({ name: 'tool::load', source: 'builtin' }),
]

function assembled(
  over: { disabled?: string[]; activeTool?: string | null; protectedNames?: string[] } = {},
): HubPanelEntry[] {
  return assembleEntries({
    hubEntries: FIXTURE,
    tools: TOOLS,
    disabled: over.disabled ?? ['fs::write_file'],
    activeTool: over.activeTool ?? 'fs::read_file',
    protectedNames: over.protectedNames ?? ['tool::load'],
    sessionId: 's1',
  })
}

describe('assembleEntries（插件段 strage+env + 工具段）', () => {
  it('过滤 builtin；插件按 hub.list 序；error 带 statusMessage', () => {
    const entries = assembled()
    expect(entries.map((e) => (e.kind === 'plugin' ? e.id : e.name))).toEqual([
      'p1',
      'p2',
      'env:gh',
      'fs::read_file',
      'shell::exec',
      'fs::write_file',
      'tool::load',
    ])
    const p1 = entries[0]!
    expect(p1).toMatchObject({
      kind: 'plugin',
      name: 'filesystem',
      pluginKind: 'mcp',
      status: 'connected',
      loaded: true,
      toolCount: 2,
      useCount: 4,
      readonly: false,
    })
    expect(entries[1]).toMatchObject({ kind: 'plugin', status: 'error', errorMsg: 'spawn ENOENT' })
    expect(entries[2]).toMatchObject({ kind: 'plugin', readonly: true })
    // env:gh 非 error：无 errorMsg
    expect(entries[2]).not.toHaveProperty('errorMsg')
  })

  it('工具段按 registry 全序；状态归类 disabled→protected→running→enabled', () => {
    const entries = assembled()
    expect(
      entries.slice(3).map((e) => ({
        name: e.kind === 'tool' ? e.name : '',
        state: e.kind === 'tool' ? e.state : '',
      })),
    ).toEqual([
      { name: 'fs::read_file', state: 'running' },
      { name: 'shell::exec', state: 'enabled' },
      { name: 'fs::write_file', state: 'disabled' },
      { name: 'tool::load', state: 'protected' },
    ])
  })

  it('protected 优先于 running（同一工具）', () => {
    const entries = assembled({
      activeTool: 'tool::load',
      disabled: [],
      protectedNames: ['tool::load'],
    })
    const tl = entries.find((e) => e.kind === 'tool' && e.name === 'tool::load')
    expect(tl).toMatchObject({ state: 'protected' })
  })

  it('disabled 优先于 running；无名单 default enabled', () => {
    const entries = assembled({
      disabled: ['fs::read_file'],
      activeTool: 'fs::read_file',
      protectedNames: [],
    })
    const r = entries.find((e) => e.kind === 'tool' && e.name === 'fs::read_file')
    expect(r).toMatchObject({ state: 'disabled' })
    const s = entries.find((e) => e.kind === 'tool' && e.name === 'shell::exec')
    expect(s).toMatchObject({ state: 'enabled' })
  })
})

describe('buildHubRows（线渲染）', () => {
  const full = assembled()

  it('窄屏断点常量 56', () => {
    expect(HUB_NARROW_COLUMNS).toBe(56)
  })

  it('全宽：插件行含状态点/名称/类别/计数/动作；选中行整行 accent', () => {
    const rows = buildHubRows(full, 0, {}, 80)
    expect(rows.length).toBe(8) // 3 插件 + 分隔线 + 4 工具
    expect(rows[0]!.every((s) => s.color === COLOR.accent)).toBe(true)
    const t0 = rowText(rows[0]!)
    expect(t0).toContain('filesystem')
    expect(t0).toContain('mcp loaded')
    expect(t0).toContain('2 tools')
    expect(t0).toContain('used 4×')
    expect(t0).toContain('[l]')
    expect(t0).toContain('[u]')
    expect(t0).toContain('[c]')
    expect(t0.trimEnd().endsWith('[c]')).toBe(true) // 动作列右对齐到行尾
    const t1 = rowText(rows[1]!)
    expect(t1).toContain('legacy-fs')
    expect(t1).toContain('error')
    expect(t1).toContain('spawn ENOENT')
    const t2 = rowText(rows[2]!)
    expect(t2).toContain('github')
    expect(t2).toContain('(readonly)')
    // 只读插件：动作键灰显
    const act2 = rows[2]!.find((s) => s.text.includes('[l]'))
    expect(act2?.dim).toBe(true)
  })

  it('分区线：插件段与工具段之间 ghostFaint 细线', () => {
    const rows = buildHubRows(full, 0, {}, 80)
    const sep = rows[3]!
    expect(sep).toHaveLength(1)
    expect(sep[0]!.text.includes('─')).toBe(true)
    expect(sep[0]!.color).toBe(COLOR.ghostFaint)
    expect(rowText(rows[4]!)).toContain('fs::read_file')
  })

  it('工具行状态列与动作键；running 无动作键；protected 灰显', () => {
    const rows = buildHubRows(full, 0, {}, 80)
    expect(rowText(rows[4]!)).toContain('running…')
    expect(rowText(rows[4]!)).not.toContain('[d]')
    expect(rowText(rows[5]!)).toContain('shell::exec')
    expect(rowText(rows[5]!)).toContain('enabled')
    expect(rowText(rows[5]!)).toContain('[d]')
    expect(rowText(rows[6]!)).toContain('[e]')
    expect(rowText(rows[7]!)).toContain('(protected)')
    const act7 = rows[7]!.find((s) => s.text.includes('[d]'))
    expect(act7?.dim).toBe(true)
  })

  it('展开插件：工具子行紧随其后（名称+描述截断 40）', () => {
    const rows = buildHubRows(full, 0, { p1: true }, 80)
    expect(rows.length).toBe(10)
    expect(rowText(rows[1]!)).toContain('fs::read_file')
    expect(rowText(rows[1]!)).toContain('Read a file from disk')
    expect(rowText(rows[1]!)).toContain('…') // 43 字描述截断 40
    expect(rowText(rows[2]!)).toContain('fs::write_file')
    expect(rowText(rows[3]!)).toContain('legacy-fs') // 插件行仍在
    expect(rowText(rows[5]!)).toContain('─') // 子行之后仍是分区线
  })

  it('窄屏（<56 列）：只显示状态点+名称（截断），无动作列', () => {
    const rows = buildHubRows(full, 0, {}, 50)
    for (const r of rows) {
      expect(rowText(r)).not.toContain('[l]')
      expect(rowText(r)).not.toContain('[d]')
      expect(r.length).toBeLessThanOrEqual(2)
    }
    const t0 = rowText(rows[0]!)
    expect(t0).toContain('filesystem')
  })

  it('hubRowIndexOf：映射 entry 选择到行索引（含展开子行/分区线偏移）', () => {
    expect(hubRowIndexOf(full, 0, {})).toBe(0)
    expect(hubRowIndexOf(full, 3, {})).toBe(4)
    expect(hubRowIndexOf(full, 3, { p1: true })).toBe(6)
  })
})

describe('routeHubKey（全键位 + 模式）', () => {
  const entries = assembled()
  const ctx = (mode: 'browse' | 'configure' | 'import', selection = 0) => ({
    mode,
    selection,
    entries,
  })

  it('j/k 与 down/up 移动', () => {
    expect(routeHubKey({}, 'j', ctx('browse'))).toEqual({ type: 'move', delta: 1 })
    expect(routeHubKey({}, 'J', ctx('browse'))).toEqual({ type: 'move', delta: 1 })
    expect(routeHubKey({ downArrow: true }, 'j', ctx('browse'))).toEqual({ type: 'move', delta: 1 })
    expect(routeHubKey({ name: 'down' }, 'j', ctx('browse'))).toEqual({ type: 'move', delta: 1 })
    expect(routeHubKey({}, 'k', ctx('browse'))).toEqual({ type: 'move', delta: -1 })
    expect(routeHubKey({ upArrow: true }, 'k', ctx('browse'))).toEqual({ type: 'move', delta: -1 })
    expect(routeHubKey({ name: 'up' }, 'k', ctx('browse'))).toEqual({ type: 'move', delta: -1 })
  })

  it('Enter 展开；q/esc 关闭', () => {
    expect(routeHubKey({ return: true }, '\r', ctx('browse'))).toEqual({ type: 'expand' })
    expect(routeHubKey({}, 'q', ctx('browse'))).toEqual({ type: 'close' })
    expect(routeHubKey({ escape: true }, '\x1b', ctx('browse'))).toEqual({ type: 'close' })
  })

  it('插件行：l/u/r/c；工具行：d/e；跨类型返回 null', () => {
    expect(routeHubKey({}, 'l', ctx('browse', 0))).toEqual({ type: 'load' })
    expect(routeHubKey({}, 'u', ctx('browse', 0))).toEqual({ type: 'remove' })
    expect(routeHubKey({}, 'r', ctx('browse', 0))).toEqual({ type: 'reload' })
    expect(routeHubKey({}, 'c', ctx('browse', 0))).toEqual({ type: 'configure' })
    // 运行中工具（entries[3]）不接受 d/e——用非 running 工具行（4=enabled 5=disabled）测
    expect(routeHubKey({}, 'd', ctx('browse', 4))).toEqual({ type: 'disable' })
    expect(routeHubKey({}, 'e', ctx('browse', 5))).toEqual({ type: 'enable' })
    expect(routeHubKey({}, 'd', ctx('browse', 0))).toBeNull()
    expect(routeHubKey({}, 'l', ctx('browse', 3))).toBeNull()
  })

  it('i 任意行可用；未识别键返回 null', () => {
    expect(routeHubKey({}, 'i', ctx('browse', 0))).toEqual({ type: 'import' })
    expect(routeHubKey({}, 'i', ctx('browse', 7))).toEqual({ type: 'import' })
    expect(routeHubKey({}, 'x', ctx('browse', 0))).toBeNull()
    expect(routeHubKey({}, '1', ctx('browse', 0))).toBeNull()
    expect(routeHubKey({}, 'a', ctx('browse', 0))).toBeNull()
  })

  it('configure/import 模式：仅 Enter submit / Esc cancel', () => {
    expect(routeHubKey({ return: true }, '\r', ctx('configure'))).toEqual({ type: 'submit' })
    expect(routeHubKey({ escape: true }, '\x1b', ctx('import'))).toEqual({ type: 'cancel' })
    expect(routeHubKey({}, 'j', ctx('configure'))).toBeNull()
    expect(routeHubKey({}, 'd', ctx('import'))).toBeNull()
    expect(routeHubKey({ return: true }, '\r', ctx('import'))).toEqual({ type: 'submit' })
  })
})

describe('wrapSelection（移动循环）', () => {
  it('正/负 delta 均 wrap；空列表钳 0', () => {
    expect(wrapSelection(0, 3, 1)).toBe(1)
    expect(wrapSelection(2, 3, 1)).toBe(0)
    expect(wrapSelection(0, 3, -1)).toBe(2)
    expect(wrapSelection(1, 3, -1)).toBe(0)
    expect(wrapSelection(0, 0, 1)).toBe(0)
  })
})

describe('actionReceipt（单行回执）', () => {
  const entries = assembled()

  it('插件动作回执：already loaded / loaded / uninstalled / reloaded', () => {
    // filesystem 已 loaded → already loaded；legacy-fs 未加载 → loaded
    expect(actionReceipt({ type: 'load' } as HubAction, entries, 0)).toBe(
      'already loaded filesystem',
    )
    expect(actionReceipt({ type: 'load' } as HubAction, entries, 1)).toBe('loaded legacy-fs')
    expect(actionReceipt({ type: 'remove' } as HubAction, entries, 1)).toBe('uninstalled legacy-fs')
    expect(actionReceipt({ type: 'reload' } as HubAction, entries, 0)).toBe('reloaded filesystem')
  })

  it('工具动作回执：enabled/disabled/protected/幂等', () => {
    // entries: 3 插件 + [fs::read_file(running), shell::exec(enabled), fs::write_file(disabled), tool::load(protected)]
    expect(actionReceipt({ type: 'enable' } as HubAction, entries, 5)).toBe(
      'enabled fs::write_file',
    )
    expect(actionReceipt({ type: 'disable' } as HubAction, entries, 4)).toBe('disabled shell::exec')
    expect(actionReceipt({ type: 'enable' } as HubAction, entries, 4)).toBe(
      'already enabled shell::exec',
    )
    expect(actionReceipt({ type: 'disable' } as HubAction, entries, 5)).toBe(
      'already disabled fs::write_file',
    )
    expect(actionReceipt({ type: 'enable' } as HubAction, entries, 6)).toBe('protected: tool::load')
    expect(actionReceipt({ type: 'disable' } as HubAction, entries, 6)).toBe(
      'protected: tool::load',
    )
  })

  it('move/expand/close/submit/cancel 无回执', () => {
    expect(actionReceipt({ type: 'move', delta: 1 }, entries, 0)).toBeNull()
    expect(actionReceipt({ type: 'expand' }, entries, 0)).toBeNull()
    expect(actionReceipt({ type: 'close' }, entries, 0)).toBeNull()
    expect(actionReceipt({ type: 'submit' }, entries, 0)).toBeNull()
    expect(actionReceipt({ type: 'cancel' }, entries, 0)).toBeNull()
    expect(actionReceipt({ type: 'load' }, entries, 99)).toBeNull()
  })
})

describe('parseConfigureDraft（表单解析）', () => {
  it('description= 与 env.KEY=v（| 分隔、容忍空白）', () => {
    expect(parseConfigureDraft('description=my plugin | env.K=V')).toEqual({
      ok: true,
      description: 'my plugin',
      env: { K: 'V' },
    })
    expect(parseConfigureDraft(' env.A=1 |  env.B=2 ')).toEqual({
      ok: true,
      env: { A: '1', B: '2' },
    })
    expect(parseConfigureDraft('description=hello')).toEqual({
      ok: true,
      description: 'hello',
      env: {},
    })
    expect(parseConfigureDraft('')).toEqual({ ok: true, env: {} })
  })

  it('非法/未知字段报错', () => {
    expect(parseConfigureDraft('nope')).toMatchObject({ ok: false })
    expect(parseConfigureDraft('command=rm -rf')).toMatchObject({ ok: false })
  })
})

describe('routeHubKey（运行中工具灰隐对齐）', () => {
  it('running 工具不接受 d/e（渲染层不显示动作键，路由层同步哑），protected 仍回护名文案', () => {
    const running: HubPanelEntry[] = [
      { kind: 'tool', name: 'fs::read_file', source: 'builtin', state: 'running' },
    ]
    const ctx = { mode: 'browse' as const, selection: 0, entries: running }
    expect(routeHubKey({}, 'd', ctx)).toBeNull()
    expect(routeHubKey({}, 'e', ctx)).toBeNull()
    const protectedTool = [
      { kind: 'tool', name: 'tool::search', source: 'builtin', state: 'protected' },
    ] as HubPanelEntry[]
    const pCtx = { mode: 'browse' as const, selection: 0, entries: protectedTool }
    expect(routeHubKey({}, 'd', pCtx)).toEqual({ type: 'disable' })
    expect(actionReceipt({ type: 'disable' } as HubAction, protectedTool, 0)).toBe(
      'protected: tool::search',
    )
    // 非 running 常态仍可路由
    const normal = [{ kind: 'tool', name: 'fs::write_file', source: 'builtin', state: 'disabled' }]
    const nCtx = { mode: 'browse' as const, selection: 0, entries: normal }
    expect(routeHubKey({}, 'e', nCtx)).toEqual({ type: 'enable' })
  })
})
