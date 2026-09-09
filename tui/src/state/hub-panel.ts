// 工具/插件 Hub 面板（/tools 别名 /hub）纯逻辑：数据装配 / 行渲染 / 键位路由 / 回执文案。
// 独立于 Ink —— buildHubRows 产出 Line（Segment[]），渲染由 ui/hub-panel.tsx 承担。
// 布局约定（80 列基准）：顶栏下眉标行 + 条目区 + 底部键位提示行；条目行 =
// [状态点, 名称(定宽), 类别/状态, 计数, (只读/错误), 动作列(右对齐)]。
import stringWidth from 'string-width'
import type { PluginHubEntry, PluginHubStatus, ToolDefinition } from '@waw/shared-types'
import { BUILTIN_PLUGIN_ID } from '../agent/tools/builtin-ids.js'
import { COLOR, SYMBOL } from '../theme.js'
import { clipLine, lineWidth, type Line, type Segment } from '../ui/viewport-lines.js'

/** 窄屏断点：< 56 列只显示 [状态点, 名称截断]（动作列/类别列隐掉） */
export const HUB_NARROW_COLUMNS = 56
/** 名称列定宽范围（动态：最长名 +2，夹在此区间） */
const NAME_COL_MIN = 8
const NAME_COL_MAX = 24

// ---------------------------------------------------------------------------
// 面板条目模型
// ---------------------------------------------------------------------------

export type HubToolState = 'enabled' | 'disabled' | 'protected' | 'running'

export type HubPanelEntry =
  | {
      kind: 'plugin'
      id: string
      name: string
      pluginKind: string
      status: PluginHubStatus
      loaded: boolean
      toolCount: number
      useCount: number
      readonly: boolean
      errorMsg?: string
    }
  | {
      kind: 'tool'
      name: string
      source: string
      state: HubToolState
      /** 未统计（ToolDefinition 无逐工具使用计数）；幂等保留字段供后续填充 */
      useCount?: number
      /** 所属插件 id（展开插件工具子列表用；registry 过滤所得） */
      pluginId?: string
      description?: string
    }

// ---------------------------------------------------------------------------
// 数据装配：hub.list（stored+env）→ 插件段 + registry.list → 工具段
// ---------------------------------------------------------------------------

export interface AssembleHubDeps {
  /** hub.list() 全量（含 builtin；本函数过滤） */
  hubEntries: PluginHubEntry[]
  tools: ToolDefinition[]
  /** 当前会话禁用名单（toolDisables.list(sessionId)） */
  disabled: string[]
  /** 运行中工具名（activeTool.tool） */
  activeTool: string | null
  /** PROTECTED_TOOL_NAMES */
  protectedNames: string[]
  sessionId: string
}

/**
 * 面板条目装配：插件段（非 builtin，按 hub.list 序）→ 工具段（registry 全序）。
 * 工具状态归类优先级：disabled 名单 → protected → running → enabled。
 */
export function assembleEntries(deps: AssembleHubDeps): HubPanelEntry[] {
  const out: HubPanelEntry[] = []
  const disabledSet = new Set(deps.disabled)
  const protectedSet = new Set(deps.protectedNames)
  for (const h of deps.hubEntries) {
    if (h.id === BUILTIN_PLUGIN_ID) continue
    const pluginEntry: Extract<HubPanelEntry, { kind: 'plugin' }> = {
      kind: 'plugin',
      id: h.id,
      name: h.name,
      pluginKind: h.kind,
      status: h.status,
      loaded: h.loaded ?? false,
      toolCount: h.toolCount,
      useCount: h.useCount ?? 0,
      readonly: h.readonly ?? false,
    }
    if (h.status === 'error' && h.statusMessage) pluginEntry.errorMsg = h.statusMessage
    out.push(pluginEntry)
  }
  for (const t of deps.tools) {
    const state: HubToolState = disabledSet.has(t.name)
      ? 'disabled'
      : protectedSet.has(t.name)
        ? 'protected'
        : deps.activeTool === t.name
          ? 'running'
          : 'enabled'
    out.push({
      kind: 'tool',
      name: t.name,
      source: t.source ?? 'builtin',
      state,
      pluginId: t.pluginId,
      description: t.description,
    })
  }
  return out
}

// ---------------------------------------------------------------------------
// 行渲染：buildHubRows（行由纯函数产出；选中行整行 accent）
// ---------------------------------------------------------------------------

/** 文本截断（压平空白；超过 max 以 … 收尾） */
function truncateText(text: string, max: number): string {
  const t = (text ?? '').replace(/\s+/g, ' ').trim()
  if (t.length <= max) return t
  return `${t.slice(0, Math.max(0, max - 1))}…`
}

function pluginPoint(status: PluginHubStatus): Segment {
  if (status === 'connected') return { text: `${SYMBOL.bullet} `, color: COLOR.ok }
  if (status === 'error') return { text: '✗ ', color: COLOR.err }
  return { text: '○ ', color: COLOR.ghost }
}

function toolPoint(state: HubToolState): Segment {
  if (state === 'enabled') return { text: `${SYMBOL.bullet} `, color: COLOR.ok }
  if (state === 'disabled') return { text: '○ ', color: COLOR.ghost }
  if (state === 'protected') return { text: '◢ ', color: COLOR.warn }
  return { text: `${SYMBOL.pending} `, color: COLOR.warn }
}

/** 选中行整行 accent（状态点颜色也统一让位——一屏只此一处亮） */
function applySelection(row: Line, selected: boolean): Line {
  if (!selected) return row
  return row.map((s) => ({ ...s, color: COLOR.accent }))
}

/** 动作列右对齐：数据体之后补空格段，使动作列贴行尾（columns-1 内） */
function withActionGap(body: Line, actions: Segment | null, columns: number): Line {
  if (!actions) return clipLine(body, columns)
  const gap = Math.max(2, columns - 1 - lineWidth(body) - stringWidth(actions.text))
  return clipLine([...body, { text: ' '.repeat(gap) }, actions], columns)
}

function pluginRow(
  e: Extract<HubPanelEntry, { kind: 'plugin' }>,
  sel: boolean,
  narrow: boolean,
  nameCol: number,
  columns: number,
): Line {
  const point = pluginPoint(e.status)
  if (narrow) {
    return applySelection([point, { text: truncateText(e.name, Math.max(2, columns - 2)) }], sel)
  }
  const statusLabel = e.status === 'connected' ? 'loaded' : e.status
  const parts: Segment[] = [
    { text: e.name.padEnd(nameCol) },
    { text: ` ${e.pluginKind} ${statusLabel}` },
    { text: `  ${e.toolCount} tools` },
  ]
  if (e.useCount > 0) parts.push({ text: `  used ${e.useCount}×`, dim: true })
  if (e.readonly) parts.push({ text: '  (readonly)', dim: true })
  if (e.errorMsg) parts.push({ text: `  ${truncateText(e.errorMsg, 30)}`, dim: true })
  const actions: Segment = { text: '[l] [r] [u] [c]', dim: e.readonly }
  return applySelection(withActionGap([point, ...parts], actions, columns), sel)
}

function toolRow(
  e: Extract<HubPanelEntry, { kind: 'tool' }>,
  sel: boolean,
  narrow: boolean,
  nameCol: number,
  columns: number,
): Line {
  const point = toolPoint(e.state)
  if (narrow) {
    return applySelection([point, { text: truncateText(e.name, Math.max(2, columns - 2)) }], sel)
  }
  let label: string
  let actions: Segment | null
  if (e.state === 'running') {
    label = 'running…'
    actions = null
  } else if (e.state === 'protected') {
    label = 'protected'
    actions = { text: '[d] [e] (protected)', dim: true }
  } else if (e.state === 'enabled') {
    label = 'enabled'
    actions = { text: '[d]', dim: false }
  } else {
    label = 'disabled'
    actions = { text: '[e]', dim: false }
  }
  const parts: Segment[] = [{ text: e.name.padEnd(nameCol) }, { text: ` ${e.source} ${label}` }]
  return applySelection(withActionGap([point, ...parts], actions, columns), sel)
}

function subRow(
  e: Extract<HubPanelEntry, { kind: 'tool' }>,
  narrow: boolean,
  nameCol: number,
  columns: number,
): Line {
  const lead: Segment = { text: '  ⎿ ', color: COLOR.ghostFaint, dim: true }
  if (narrow) {
    return [lead, { text: truncateText(e.name, Math.max(2, columns - 5)) }]
  }
  const parts: Segment[] = [lead, { text: e.name.padEnd(nameCol), color: COLOR.tool }]
  if (e.description) parts.push({ text: `  ${truncateText(e.description, 40)}`, dim: true })
  return clipLine(parts, columns)
}

/** 行计划：主行 ↔ entry 索引；子行（展开工具）/分区线带 null */
type PlanItem =
  { kind: 'row'; idx: number } | { kind: 'sep' } | { kind: 'sub'; entry: HubPanelEntry }

function planRows(entries: HubPanelEntry[], expanded: Record<string, boolean>): PlanItem[] {
  const plan: PlanItem[] = []
  let prevKind: 'plugin' | 'tool' | null = null
  for (let i = 0; i < entries.length; i += 1) {
    const e = entries[i]
    if (!e) continue
    if (prevKind === 'plugin' && e.kind === 'tool') plan.push({ kind: 'sep' })
    plan.push({ kind: 'row', idx: i })
    if (e.kind === 'plugin' && expanded[e.id]) {
      for (const t of entries) {
        if (t.kind === 'tool' && t.pluginId === e.id) plan.push({ kind: 'sub', entry: t })
      }
    }
    prevKind = e.kind
  }
  return plan
}

/**
 * 面板条目 → 渲染行。插件段与工具段之间插入 ghostFaint 细线；
 * 展开插件（expanded[id]=true）时其工具（按 registry pluginId 过滤）以子行紧随其后。
 * 窄屏（columns < 56）仅 [状态点, 名称截断]。
 */
export function buildHubRows(
  entries: HubPanelEntry[],
  selection: number,
  expanded: Record<string, boolean>,
  columns: number,
): Line[] {
  const narrow = columns < HUB_NARROW_COLUMNS
  let maxName = 0
  for (const e of entries) maxName = Math.max(maxName, stringWidth(e.name))
  const nameCol = Math.min(NAME_COL_MAX, Math.max(NAME_COL_MIN, maxName + 2))
  const out: Line[] = []
  for (const item of planRows(entries, expanded)) {
    if (item.kind === 'sep') {
      out.push([
        {
          text: SYMBOL.hline.repeat(Math.max(2, columns - 4)),
          color: COLOR.ghostFaint,
          dim: true,
        },
      ])
      continue
    }
    if (item.kind === 'sub') {
      const t = item.entry
      if (t.kind !== 'tool') continue
      out.push(subRow(t, narrow, nameCol, columns))
      continue
    }
    const e = entries[item.idx]
    if (!e) continue
    const sel = item.idx === selection
    out.push(
      e.kind === 'plugin'
        ? pluginRow(e, sel, narrow, nameCol, columns)
        : toolRow(e, sel, narrow, nameCol, columns),
    )
  }
  return out
}

/** entry 选择索引 → 渲染行索引（未找到/越界回退 0；子行/分区线不参与选择） */
export function hubRowIndexOf(
  entries: HubPanelEntry[],
  selection: number,
  expanded: Record<string, boolean>,
): number {
  const idx = planRows(entries, expanded).findIndex((p) => p.kind === 'row' && p.idx === selection)
  return idx === -1 ? 0 : idx
}

// ---------------------------------------------------------------------------
// 键位路由：browse 全键位；configure/import 仅 Enter submit / Esc cancel
// ---------------------------------------------------------------------------

export type HubMode = 'browse' | 'configure' | 'import'

export type HubAction =
  | { type: 'move'; delta: 1 | -1 }
  | { type: 'expand' }
  | { type: 'load' }
  | { type: 'remove' }
  | { type: 'reload' }
  | { type: 'enable' }
  | { type: 'disable' }
  | { type: 'configure' }
  | { type: 'import' }
  | { type: 'submit' }
  | { type: 'cancel' }
  | { type: 'close' }

/** Ink useInput key 的窄接口（兼容 node-keypress 的 name 字段） */
export interface HubKey {
  name?: string
  upArrow?: boolean
  downArrow?: boolean
  return?: boolean
  escape?: boolean
}

export function routeHubKey(
  key: HubKey,
  ch: string,
  ctx: { mode: HubMode; selection: number; entries: HubPanelEntry[] },
): HubAction | null {
  if (ctx.mode !== 'browse') {
    if (key.escape) return { type: 'cancel' }
    if (key.return) return { type: 'submit' }
    return null
  }
  const lower = (ch ?? '').toLowerCase()
  if (key.escape) return { type: 'close' }
  if (key.return) return { type: 'expand' }
  if (key.downArrow || key.name === 'down' || lower === 'j') return { type: 'move', delta: 1 }
  if (key.upArrow || key.name === 'up' || lower === 'k') return { type: 'move', delta: -1 }
  if (lower === 'q') return { type: 'close' }
  if (lower === 'i') return { type: 'import' }
  const selected = ctx.entries[ctx.selection]
  if (lower === 'c') return selected?.kind === 'plugin' ? { type: 'configure' } : null
  if (lower === 'l') return selected?.kind === 'plugin' ? { type: 'load' } : null
  if (lower === 'u') return selected?.kind === 'plugin' ? { type: 'remove' } : null
  if (lower === 'r') return selected?.kind === 'plugin' ? { type: 'reload' } : null
  // 运行中工具行不显示动作键（渲染层灰隐）——路由层同步不响应，避免「假回执」
  if (lower === 'd')
    return selected?.kind === 'tool' && selected.state !== 'running' ? { type: 'disable' } : null
  if (lower === 'e')
    return selected?.kind === 'tool' && selected.state !== 'running' ? { type: 'enable' } : null
  return null
}

/** 移动循环（store.hubMove 使用；空列表钳 0） */
export function wrapSelection(selection: number, length: number, delta: number): number {
  if (length <= 0) return 0
  return (selection + delta + length) % length
}

// ---------------------------------------------------------------------------
// 回执文案：单行（动作执行前由 run-controller 取用；null = 无回执）
// ---------------------------------------------------------------------------

export function actionReceipt(
  action: HubAction,
  entries: HubPanelEntry[],
  selection: number,
): string | null {
  const selected = entries[selection]
  switch (action.type) {
    case 'load':
      if (selected?.kind !== 'plugin') return null
      return selected.loaded ? `already loaded ${selected.name}` : `loaded ${selected.name}`
    case 'remove':
      return selected?.kind === 'plugin' ? `uninstalled ${selected.name}` : null
    case 'reload':
      return selected?.kind === 'plugin' ? `reloaded ${selected.name}` : null
    case 'enable': {
      if (selected?.kind !== 'tool') return null
      if (selected.state === 'protected') return `protected: ${selected.name}`
      if (selected.state === 'enabled') return `already enabled ${selected.name}`
      return `enabled ${selected.name}`
    }
    case 'disable': {
      if (selected?.kind !== 'tool') return null
      if (selected.state === 'protected') return `protected: ${selected.name}`
      if (selected.state === 'disabled') return `already disabled ${selected.name}`
      return `disabled ${selected.name}`
    }
    default:
      return null
  }
}

// ---------------------------------------------------------------------------
// configure 表单解析：单行输入，| 分隔（提示行同步声明）
// ---------------------------------------------------------------------------

export interface ConfigureDraftParsed {
  ok: true
  description?: string
  env: Record<string, string>
}

export function parseConfigureDraft(
  draft: string,
): ConfigureDraftParsed | { ok: false; error: string } {
  const env: Record<string, string> = {}
  let description: string | undefined
  for (const raw of draft.split(/\r?\n|\|/)) {
    const part = raw.trim()
    if (!part) continue
    const eq = part.indexOf('=')
    if (eq <= 0) return { ok: false, error: `invalid line: ${part}` }
    const key = part.slice(0, eq).trim()
    const value = part.slice(eq + 1).trim()
    if (key === 'description') {
      description = value
      continue
    }
    if (key.startsWith('env.')) {
      const envKey = key.slice('env.'.length).trim()
      if (!envKey) return { ok: false, error: `invalid line: ${part}` }
      env[envKey] = value
      continue
    }
    return { ok: false, error: `unknown field: ${key}` }
  }
  return { ok: true, description, env }
}
