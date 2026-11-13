/**
 * 工具结果 → 结构化视图（Phase 1/C2）。
 *
 * 工具结果是 jsonResult 的 pretty JSON（见 TUI `tools/_result.ts`），但同一个
 * capability 下形态并不统一：`shell::list` 属 shell 族却返回广告快照，宿主重启
 * 后 `mem::read_graph` 可能读到空图。因此这里只在**形状确实匹配**时给结构化视图，
 * 其余一律退回 `raw`（卡片仍显示原文），绝不把 JSON 猜成半截结构。
 *
 * 纯函数、无 React：desktop 的 vitest 是 node 环境，视图分支靠这里覆盖单测，
 * 组件只负责排版。字段缺席不是错误——视图用空串/`null` 表达，由组件给出空态。
 */
import { toolCapability } from '../tools/catalog'

export type ToolResultView =
  | { kind: 'shell'; view: ShellResultView }
  | { kind: 'search'; view: SearchResultView }
  | { kind: 'diagnostics'; view: DiagnosticsResultView }
  | { kind: 'install'; view: InstallResultView }
  | { kind: 'file-list'; view: FileListResultView }
  | { kind: 'memory-graph'; view: MemoryGraphResultView }
  | { kind: 'raw'; text: string; failed: boolean }

export type ToolViewInput = {
  name: string
  status: 'running' | 'done' | 'error'
  result: string
}

export type ShellResultView = {
  exitCode: number | null
  timedOut: boolean
  truncated: boolean
  hint: string
  stdout: string
  stderr: string
}

export type SearchItem = {
  title: string
  url: string
  snippet: string
}

export type SearchResultView = {
  query: string
  items: SearchItem[]
  notice: string
  error: string
  hint: string
}

export type DiagnosticItem = {
  file: string
  line: number | null
  column: number | null
  severity: string
  message: string
}

export type DiagnosticsResultView = {
  ok: boolean
  filesChecked: number | null
  truncated: boolean
  items: DiagnosticItem[]
  missing: string[]
  error: string
}

export type InstallResultView = {
  name: string
  id: string
  ref: string
  kind: string
  status: string
  toolCount: number | null
  tools: string[]
  files: number | null
  description: string
  installPath: string
  statusMessage: string
  error: string
}

export type FileEntry = {
  name: string
  isDir: boolean
  size: number | null
  /** 归一为 `YYYY-MM-DD`；读不出时为空串。 */
  modTime: string
}

export type FileListResultView = {
  path: string
  entries: FileEntry[]
  error: string
}

export type MemoryGraphResultView = {
  entities: number
  relations: number
  types: Array<{ type: string; count: number }>
  names: string[]
  error: string
}

/** 解析成普通对象；不是 JSON 对象（纯文本、数组、截断）一律 null。 */
function parseObject(text: string): Record<string, unknown> | null {
  const trimmed = text.trim()
  if (!trimmed.startsWith('{')) return null
  try {
    const value: unknown = JSON.parse(trimmed)
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null
    return value as Record<string, unknown>
  } catch {
    // 宿主把结果截到 4000 字符：长输出会被切成半截 JSON，交给 raw 保真。
    return null
  }
}

function textField(obj: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = obj[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

function numberField(obj: Record<string, unknown>, ...keys: string[]): number | null {
  for (const key of keys) {
    const value = obj[key]
    if (typeof value === 'number' && Number.isFinite(value)) return value
  }
  return null
}

function listField(value: unknown): unknown[] | null {
  return Array.isArray(value) ? value : null
}

// —— shell ——

function shellView(obj: Record<string, unknown>): ShellResultView | null {
  const hasStreams = typeof obj.stdout === 'string' || typeof obj.stderr === 'string'
  const hasOutcome =
    typeof obj.exitCode === 'number' || obj.timedOut === true || typeof obj.truncated === 'boolean'
  if (!hasStreams && !hasOutcome) return null
  return {
    exitCode: numberField(obj, 'exitCode'),
    timedOut: obj.timedOut === true,
    truncated: obj.truncated === true,
    hint: textField(obj, 'hint'),
    stdout: typeof obj.stdout === 'string' ? obj.stdout : '',
    stderr: typeof obj.stderr === 'string' ? obj.stderr : '',
  }
}

// —— 搜索结果（web::search / searxng） ——

function searchView(obj: Record<string, unknown>): SearchResultView | null {
  const rows = listField(obj.results)
  const error = textField(obj, 'error')
  const counted = typeof obj.count === 'number' || typeof obj.query === 'string'
  if (!rows && !error && !counted) return null
  const items: SearchItem[] = []
  for (const row of rows ?? []) {
    if (!row || typeof row !== 'object') continue
    const item = row as Record<string, unknown>
    const title = textField(item, 'title')
    const url = textField(item, 'url')
    // 标题与 URL 是列表的骨架；缺一个就无法点击或辨认，宁可不显示这一行。
    if (!title || !url) continue
    items.push({ title, url, snippet: textField(item, 'content', 'snippet') })
  }
  return {
    query: textField(obj, 'query'),
    items,
    notice: textField(obj, 'notice'),
    error,
    hint: textField(obj, 'hint'),
  }
}

// —— 语法诊断（code::syntax） ——

function diagnosticsView(obj: Record<string, unknown>): DiagnosticsResultView | null {
  const rows = listField(obj.diagnostics)
  const error = textField(obj, 'error')
  const addressed =
    typeof obj.ok === 'boolean' || typeof obj.filesChecked === 'number' || rows !== null
  if (!addressed && !error) return null
  const items: DiagnosticItem[] = []
  for (const row of rows ?? []) {
    if (!row || typeof row !== 'object') continue
    const diag = row as Record<string, unknown>
    const message = textField(diag, 'message')
    const file = textField(diag, 'file')
    if (!message && !file) continue
    items.push({
      file,
      line: numberField(diag, 'line'),
      column: numberField(diag, 'column'),
      severity: textField(diag, 'severity') || 'error',
      message,
    })
  }
  const missing = listField(obj.missingCheckers)
  // An older host may omit `ok`. Deriving it from the diagnostics keeps the
  // card honest: a payload that listed nothing did not fail, and calling it
  // "有问题" would send the reader to fix a problem that was never reported.
  const ok = typeof obj.ok === 'boolean' ? obj.ok : items.length === 0 && !error
  return {
    ok,
    filesChecked: numberField(obj, 'filesChecked'),
    truncated: obj.truncated === true,
    items,
    missing: (missing ?? []).filter((item): item is string => typeof item === 'string'),
    error,
  }
}

// —— 插件安装（plugin::install） ——

function installView(obj: Record<string, unknown>): InstallResultView | null {
  const error = textField(obj, 'error')
  const identified = ['name', 'id', 'packageRef', 'ref', 'installPath', 'kind', 'status'].some(
    (key) => typeof obj[key] === 'string' && (obj[key] as string).trim(),
  )
  if (!identified && !error) return null
  const tools = listField(obj.tools)?.filter((item): item is string => typeof item === 'string')
  return {
    name: textField(obj, 'name', 'id'),
    id: textField(obj, 'id'),
    ref: textField(obj, 'packageRef', 'ref'),
    kind: textField(obj, 'kind'),
    status: textField(obj, 'status'),
    toolCount: numberField(obj, 'toolCount') ?? (tools ? tools.length : null),
    tools: tools ?? [],
    files: listField(obj.files)?.length ?? null,
    description: textField(obj, 'description'),
    installPath: textField(obj, 'installPath'),
    statusMessage: textField(obj, 'statusMessage'),
    error,
  }
}

// —— 文件列表（fs::list_dir / bdy::ls） ——

/** bdy-core 的 mtime 可能是秒或毫秒，fs 用 ISO 字符串——统一成日期，读不出就留空。 */
export function fileDate(value: unknown): string {
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value)
    if (!Number.isNaN(parsed)) return new Date(parsed).toISOString().slice(0, 10)
  }
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const ms = value < 1e12 ? value * 1000 : value
    // Out-of-range numbers (a corrupt mtime) make `toISOString` throw; the
    // card must render the rest of the listing instead of dying on one row.
    const date = new Date(ms)
    return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10)
  }
  return ''
}

function fileListView(obj: Record<string, unknown>): FileListResultView | null {
  const rows = listField(obj.entries)
  const error = textField(obj, 'error')
  const path = textField(obj, 'path')
  if (!rows && !error && !path) return null
  const entries: FileEntry[] = []
  for (const row of rows ?? []) {
    if (!row || typeof row !== 'object') continue
    const entry = row as Record<string, unknown>
    const name = textField(entry, 'name')
    if (!name) continue
    entries.push({
      name,
      isDir: entry.isDir === true,
      size: numberField(entry, 'size'),
      modTime: fileDate(entry.modTime ?? entry.mtime),
    })
  }
  return { path, entries, error }
}

// —— 记忆图谱（mem::read_graph） ——

function memoryGraphView(obj: Record<string, unknown>): MemoryGraphResultView | null {
  const entities = listField(obj.entities)
  const relations = listField(obj.relations)
  const error = textField(obj, 'error')
  if (!entities && !relations && !error) return null
  const typeCounts = new Map<string, number>()
  const names: string[] = []
  for (const row of entities ?? []) {
    if (!row || typeof row !== 'object') continue
    const entity = row as Record<string, unknown>
    const name = textField(entity, 'name')
    if (!name) continue
    if (names.length < 5) names.push(name)
    const type = textField(entity, 'entityType') || '未分类'
    typeCounts.set(type, (typeCounts.get(type) ?? 0) + 1)
  }
  const types = [...typeCounts.entries()]
    .map(([type, count]) => ({ type, count }))
    .sort((a, b) => b.count - a.count || a.type.localeCompare(b.type))
    .slice(0, 6)
  return {
    entities: entities?.length ?? 0,
    relations: relations?.length ?? 0,
    types,
    names,
    error,
  }
}

/**
 * 选视图：capability 决定「问哪种形状」，形状不匹配就退回原文。
 * 语法检查在失败时也带结构化 payload（isError=true），这里仍给诊断视图——
 * 用户要看的是行列位置，不是缩进过的 JSON。
 */
export function buildToolResultView(tool: ToolViewInput): ToolResultView {
  const cap = toolCapability(tool.name)
  const obj = parseObject(tool.result)

  if (cap.isShell && obj) {
    const view = shellView(obj)
    if (view) return { kind: 'shell', view }
  }
  if (cap.isSearchResults && obj) {
    const view = searchView(obj)
    if (view) return { kind: 'search', view }
  }
  if (cap.isDiagnostics && obj) {
    const view = diagnosticsView(obj)
    if (view) return { kind: 'diagnostics', view }
  }
  if (cap.isInstall && obj) {
    const view = installView(obj)
    if (view) return { kind: 'install', view }
  }
  if (cap.isFileList && obj) {
    const view = fileListView(obj)
    if (view) return { kind: 'file-list', view }
  }
  if (cap.isMemoryGraph && obj) {
    const view = memoryGraphView(obj)
    if (view) return { kind: 'memory-graph', view }
  }
  return { kind: 'raw', text: tool.result, failed: tool.status === 'error' }
}

/** 原始结果里的失败原因：先看结构化 error/message，再退回首行非空文本。 */
export function failureReason(text: string): string {
  const trimmed = text.trim()
  if (!trimmed) return ''
  const obj = parseObject(trimmed)
  if (obj) {
    const message = textField(obj, 'error', 'message', 'statusMessage', 'reason')
    if (message) return clip(message, 240)
  }
  const line = trimmed.split('\n').find((item) => item.trim()) ?? ''
  return clip(line.trim(), 240)
}

/** 失败卡的「下一步」：按工具族给可执行动作，不给泛泛的「请重试」。 */
export function failureNextStep(name: string): string {
  const cap = toolCapability(name)
  if (cap.isShell) return '检查命令与工作目录；stderr 为空时加 -v/--debug 再跑一次。'
  if (cap.isSearchResults) return '确认本机 searxng 在运行（SEARXNG_URL），或换关键词重试。'
  if (cap.isDiagnostics) return '修正上述文件:行:列后重跑 code::syntax。'
  if (cap.isInstall) return '检查 ref、网络与插件 Hub 状态，修正后重新安装。'
  if (cap.isFileList) return '确认路径在工作区内；先用 fs::stat_path 看它是否存在。'
  if (cap.isMemoryGraph) return '确认记忆目录可读；空图谱用 mem::create_entities 写入。'
  return '展开参数与原始输出定位原因，修正后重试；也可换用等价工具。'
}

export function formatBytes(size: number | null): string {
  if (size === null || !Number.isFinite(size) || size < 0) return ''
  if (size < 1024) return `${size} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = size / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}
