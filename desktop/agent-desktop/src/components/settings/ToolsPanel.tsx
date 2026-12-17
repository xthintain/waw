import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  isTuiHostConnected,
  probeTuiHost,
  tuiFetchTools,
  tuiPolishToolGuidance,
  tuiSaveToolGuidance,
} from '../../agent/tui-host-api'
import type { TuiToolEntry } from '../../agent/tui-types'
import { BUILTIN_TOOLS, TOOL_CATEGORY_ORDER, categoryLabel } from '../../tools/catalog'
import type { BuiltinToolEntry } from '../../tools/types'
import {
  canPolish,
  draftDirty,
  guidanceCoverage,
  guidanceOverrideCount,
  isEditingVisible,
  orderGuidance,
  type ToolGuidanceRow,
} from '../../settings/tool-guidance'

const PAGE_SIZE = 12
/** Mirrors the host's `MAX_GUIDANCE_CHARS`. */
const MAX_GUIDANCE_CHARS = 4_000
const QUICK_CATEGORY_LIMIT = 5

type ToolsTab = 'catalog' | 'guidance' | 'permissions'

type Props = {
  /** 权限策略面板（Shell / 工具黑名单），由 Settings 传入 */
  policy: ReactNode
}

type CatalogRow = BuiltinToolEntry & {
  kind: string
  state: string
  liveDesc: string
  usage: string
  usageDefault?: string
  overridden?: boolean
  source: string
}

function inferCategory(name: string): string {
  if (name.startsWith('fs::')) return 'fs'
  if (name.startsWith('shell::')) return 'shell'
  if (name.startsWith('web::')) return 'web'
  if (name.startsWith('code::')) return 'code'
  if (name.startsWith('workspace::')) return 'workspace'
  if (name.startsWith('session::')) return 'session'
  if (name.startsWith('cmd::')) return 'cmd'
  if (name.startsWith('workflow::')) return 'workflow'
  if (name.startsWith('plugin::')) return 'plugin'
  if (name.startsWith('tool::')) return 'tool'
  if (name.startsWith('sandbox::')) return 'sandbox'
  if (name.startsWith('mem::')) return 'memory'
  if (name.startsWith('llm::')) return 'llm'
  if (name.startsWith('bdy::')) return 'bdy'
  if (name === 'browser_use') return 'browser'
  if (name.startsWith('ui::')) return 'ui'
  if (name.startsWith('misc::')) return 'misc'
  return 'misc'
}

function toCatalogRow(live: TuiToolEntry, meta?: BuiltinToolEntry): CatalogRow {
  const category = meta?.category ?? inferCategory(live.name)
  return {
    name: live.name,
    displayName: meta?.displayName ?? live.name,
    category,
    summary: meta?.summary ?? live.desc?.slice(0, 80) ?? live.state,
    description: live.desc || meta?.description || '',
    hitl: meta?.hitl,
    kind: live.kind,
    state: live.state,
    liveDesc: live.desc ?? '',
    usage: live.usage?.trim() ?? '',
    ...(live.overridden ? { overridden: true, usageDefault: live.usageDefault ?? '' } : {}),
    source: live.source ?? '',
  }
}

/**
 * 紧凑智能分页序列：避免 15 个页码挤成一排，始终保持 ≤ 7 项。
 */
function buildPageTokens(current: number, total: number): Array<number | 'ellipsis'> {
  if (total <= 6) return Array.from({ length: total }, (_, i) => i)
  const set = new Set<number>([0, total - 1, current])
  if (current <= 2) {
    set.add(1)
    set.add(2)
  } else if (current >= total - 3) {
    set.add(total - 2)
    set.add(total - 3)
  } else {
    set.add(current - 1)
    set.add(current + 1)
  }
  const sorted = [...set].filter((i) => i >= 0 && i < total).sort((a, b) => a - b)
  const tokens: Array<number | 'ellipsis'> = []
  for (let i = 0; i < sorted.length; i += 1) {
    const idx = sorted[i]!
    if (i > 0 && idx - sorted[i - 1]! > 1) tokens.push('ellipsis')
    tokens.push(idx)
  }
  return tokens
}

export function ToolsPanel({ policy }: Props) {
  const [activeTab, setActiveTab] = useState<ToolsTab>('catalog')
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<string>('all')
  const [moreCatOpen, setMoreCatOpen] = useState(false)
  const moreCatRef = useRef<HTMLDivElement>(null)
  const [page, setPage] = useState(0)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [liveTools, setLiveTools] = useState<TuiToolEntry[]>([])
  const [liveNote, setLiveNote] = useState('')
  const [showAllGuide, setShowAllGuide] = useState(false)
  const [editing, setEditing] = useState<{ name: string; draft: string } | null>(null)
  const [editBusy, setEditBusy] = useState<'save' | 'polish' | null>(null)
  const [editNote, setEditNote] = useState<{ text: string; err?: boolean } | null>(null)

  useEffect(() => {
    void (async () => {
      const ok = isTuiHostConnected() || (await probeTuiHost())
      if (!ok) {
        setLiveNote('TUI host 未连接 — 请先 pnpm --filter @waw/tui host')
        setLiveTools([])
        return
      }
      setLiveNote('')
      setLiveTools(await tuiFetchTools())
    })()
  }, [])

  useEffect(() => {
    if (!moreCatOpen) return
    const onDown = (event: PointerEvent) => {
      if (!moreCatRef.current?.contains(event.target as Node)) setMoreCatOpen(false)
    }
    window.addEventListener('pointerdown', onDown)
    return () => window.removeEventListener('pointerdown', onDown)
  }, [moreCatOpen])

  const metaByName = useMemo(() => {
    const map = new Map<string, BuiltinToolEntry>()
    for (const t of BUILTIN_TOOLS) map.set(t.name, t)
    return map
  }, [])

  const catalog = useMemo(
    () => liveTools.map((t) => toCatalogRow(t, metaByName.get(t.name))),
    [liveTools, metaByName],
  )

  const categoryCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const tool of catalog) {
      counts.set(tool.category, (counts.get(tool.category) ?? 0) + 1)
    }
    return TOOL_CATEGORY_ORDER.filter((id) => (counts.get(id) ?? 0) > 0).map((id) => ({
      id,
      label: categoryLabel(id),
      count: counts.get(id) ?? 0,
    }))
  }, [catalog])

  const quickCategories = categoryCounts.slice(0, QUICK_CATEGORY_LIMIT)
  const overflowCategories = categoryCounts.slice(QUICK_CATEGORY_LIMIT)
  const selectedOverflow = overflowCategories.find((item) => item.id === category) ?? null

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return catalog.filter((tool) => {
      if (category !== 'all' && tool.category !== category) return false
      if (!q) return true
      const hay = [
        tool.name,
        tool.displayName,
        tool.summary,
        tool.description,
        tool.liveDesc,
        categoryLabel(tool.category),
        tool.kind,
        tool.state,
      ]
        .join(' ')
        .toLowerCase()
      return hay.includes(q)
    })
  }, [query, category, catalog])

  const flat = filtered
  const pageCount = Math.max(1, Math.ceil(flat.length / PAGE_SIZE))
  const safePage = Math.min(page, pageCount - 1)
  const pageStart = safePage * PAGE_SIZE
  const pageTools = flat.slice(pageStart, pageStart + PAGE_SIZE)
  const pageTokens = useMemo(() => buildPageTokens(safePage, pageCount), [safePage, pageCount])

  const allBuiltinGuidance = useMemo<ToolGuidanceRow[]>(
    () =>
      orderGuidance(
        catalog
          .filter((tool) => tool.kind === 'tool' && (!tool.source || tool.source === 'builtin'))
          .map((tool) => ({
            name: tool.name,
            category: tool.category,
            summary: tool.summary,
            usage: tool.usage,
            ...(tool.overridden ? { overridden: true, usageDefault: tool.usageDefault } : {}),
          })),
      ),
    [catalog],
  )
  const totalCoverage = useMemo(() => guidanceCoverage(allBuiltinGuidance), [allBuiltinGuidance])

  const guidanceRows = useMemo<ToolGuidanceRow[]>(
    () =>
      orderGuidance(
        flat
          .filter((tool) => tool.kind === 'tool' && (!tool.source || tool.source === 'builtin'))
          .map((tool) => ({
            name: tool.name,
            category: tool.category,
            summary: tool.summary,
            usage: tool.usage,
            ...(tool.overridden ? { overridden: true, usageDefault: tool.usageDefault } : {}),
          })),
      ),
    [flat],
  )
  const coverage = useMemo(() => guidanceCoverage(guidanceRows), [guidanceRows])
  const guideRows = showAllGuide ? guidanceRows : coverage.missing
  const overrideCount = useMemo(() => guidanceOverrideCount(guidanceRows), [guidanceRows])

  async function refreshTools(): Promise<void> {
    setLiveTools(await tuiFetchTools())
  }

  function startEdit(row: ToolGuidanceRow): void {
    setEditing({ name: row.name, draft: row.usage })
    setEditNote(null)
  }

  function openGuidanceEditorFromCatalog(tool: CatalogRow): void {
    setActiveTab('guidance')
    setShowAllGuide(true)
    setEditing({ name: tool.name, draft: tool.usage })
    setEditNote(null)
  }

  function cancelEdit(): void {
    setEditing(null)
    setEditNote(null)
  }

  async function saveEdit(): Promise<void> {
    const current = editing
    if (!current || editBusy) return
    setEditBusy('save')
    const res = await tuiSaveToolGuidance(current.name, current.draft)
    setEditBusy(null)
    if (!res.ok) {
      setEditNote({ text: res.message || '保存失败', err: true })
      return
    }
    setEditing(null)
    setEditNote({
      text: res.overridden ? '已保存，下一轮对话生效。' : '已恢复默认，下一轮对话生效。',
    })
    if (res.overridden) setShowAllGuide(true)
    await refreshTools()
  }

  async function polishEdit(): Promise<void> {
    const current = editing
    if (!current || editBusy || !canPolish(current.draft)) return
    setEditBusy('polish')
    const res = await tuiPolishToolGuidance({ name: current.name, text: current.draft })
    setEditBusy(null)
    if (!res.ok || !res.text) {
      setEditNote({ text: res.message || '润色失败', err: true })
      return
    }
    setEditing({ name: current.name, draft: res.text })
    setEditNote({
      text: res.truncated ? '润色结果过长，已截断；记得保存。' : '已替换草稿，记得保存。',
    })
  }

  async function restoreDefault(name: string): Promise<void> {
    if (editBusy) return
    setEditBusy('save')
    const res = await tuiSaveToolGuidance(name, '')
    setEditBusy(null)
    if (!res.ok) {
      setEditNote({ text: res.message || '恢复默认失败', err: true })
      return
    }
    if (editing?.name === name) setEditing(null)
    setEditNote({ text: '已恢复默认，下一轮对话生效。' })
    await refreshTools()
  }

  return (
    <section className="settings-section tools-panel">
      <header className="models-head">
        <h3>工具与权限</h3>
      </header>

      <div className="open-toolbar tools-main-tabs">
        <div className="underline-tabs" role="tablist" aria-label="工具与权限视图">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'catalog'}
            className={activeTab === 'catalog' ? 'underline-tab on' : 'underline-tab'}
            onClick={() => setActiveTab('catalog')}
          >
            工具目录 <span>{catalog.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'guidance'}
            className={activeTab === 'guidance' ? 'underline-tab on' : 'underline-tab'}
            onClick={() => setActiveTab('guidance')}
          >
            指导覆盖{' '}
            <span>
              {totalCoverage.withGuidance}/{totalCoverage.total}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'permissions'}
            className={activeTab === 'permissions' ? 'underline-tab on' : 'underline-tab'}
            onClick={() => setActiveTab('permissions')}
          >
            权限与安全
          </button>
        </div>
      </div>

      {activeTab === 'catalog' ? (
        <div className="tools-view">
          <div className="policy-quiet-line">
            <span className="policy-quiet-copy">
              <i className="dot on" aria-hidden />
              <span>命令执行免普通 HITL，仅硬编码禁止删除系统根目录与关键位置</span>
            </span>
            <button
              type="button"
              className="text-action accent"
              onClick={() => setActiveTab('permissions')}
            >
              配置权限 →
            </button>
          </div>

          <div className="tools-filter-strip">
            <label className="inline-search tools-inline-search">
              <svg width="13" height="13" viewBox="0 0 14 14" aria-hidden>
                <circle
                  cx="6"
                  cy="6"
                  r="4.25"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.4"
                />
                <path
                  d="M9.2 9.2 12 12"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                />
              </svg>
              <input
                type="search"
                value={query}
                placeholder="搜索工具名、用途或分类…"
                aria-label="搜索运行时工具"
                onChange={(event) => {
                  setQuery(event.target.value)
                  setPage(0)
                }}
              />
              {query.trim() ? (
                <button
                  type="button"
                  className="inline-search-clear"
                  aria-label="清除搜索"
                  onClick={() => {
                    setQuery('')
                    setPage(0)
                  }}
                >
                  ×
                </button>
              ) : null}
            </label>

            <div className="tools-cat-links" role="group" aria-label="工具分类">
              <button
                type="button"
                className={category === 'all' ? 'cat-link on' : 'cat-link'}
                onClick={() => {
                  setCategory('all')
                  setPage(0)
                }}
              >
                全部
              </button>
              {quickCategories.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  className={category === cat.id ? 'cat-link on' : 'cat-link'}
                  onClick={() => {
                    setCategory(cat.id)
                    setPage(0)
                  }}
                >
                  {cat.label} <span>{cat.count}</span>
                </button>
              ))}
              {overflowCategories.length > 0 ? (
                <div className="cat-more-wrap" ref={moreCatRef}>
                  <button
                    type="button"
                    className={selectedOverflow ? 'cat-link on' : 'cat-link'}
                    aria-haspopup="menu"
                    aria-expanded={moreCatOpen}
                    onClick={() => setMoreCatOpen((v) => !v)}
                  >
                    {selectedOverflow
                      ? `${selectedOverflow.label} ${selectedOverflow.count}`
                      : '更多'}{' '}
                    ▾
                  </button>
                  {moreCatOpen ? (
                    <ul className="cat-more-menu" role="menu">
                      {overflowCategories.map((cat) => (
                        <li key={cat.id}>
                          <button
                            type="button"
                            role="menuitemradio"
                            aria-checked={category === cat.id}
                            className={category === cat.id ? 'on' : undefined}
                            onClick={() => {
                              setCategory(cat.id)
                              setPage(0)
                              setMoreCatOpen(false)
                            }}
                          >
                            <span>{cat.label}</span>
                            <span className="cat-more-count">{cat.count}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>

          {liveNote ? (
            <p className="settings-row-note models-empty">{liveNote}</p>
          ) : flat.length === 0 ? (
            <p className="settings-row-note models-empty">没有匹配的工具。</p>
          ) : (
            <>
              <div className="tools-col-head" aria-hidden>
                <span>工具标识</span>
                <span>能力说明</span>
                <span>分类</span>
                <span className="tools-col-right">状态</span>
              </div>

              <ul className="tools-flat-list">
                {pageTools.map((tool) => {
                  const open = expanded === tool.name
                  const isBuiltinTool =
                    tool.kind === 'tool' && (!tool.source || tool.source === 'builtin')
                  return (
                    <li
                      key={tool.name}
                      className={open ? 'tool-flat-row open' : 'tool-flat-row'}
                      data-wired="1"
                    >
                      <button
                        type="button"
                        className="tool-flat-trigger"
                        aria-expanded={open}
                        onClick={() =>
                          setExpanded((current) => (current === tool.name ? null : tool.name))
                        }
                      >
                        <code className="tool-flat-id">{tool.name}</code>
                        <span className="tool-flat-summary">{tool.summary}</span>
                        <span className="tool-flat-cat">{categoryLabel(tool.category)}</span>
                        <span className="tool-flat-state">
                          <i className="dot on" aria-hidden />
                          <code>{tool.state || 'loaded'}</code>
                          <span className="tool-flat-chev" aria-hidden>
                            {open ? '▾' : '▸'}
                          </span>
                        </span>
                      </button>

                      {open ? (
                        <div className="tool-flat-detail">
                          <p className="tool-flat-desc">
                            {tool.description || tool.liveDesc || '—'}
                          </p>
                          <div className="tool-flat-foot">
                            <span className="tool-flat-meta">
                              来源：{tool.source || tool.kind} · 指导：
                              {tool.overridden
                                ? '已自定义覆盖'
                                : tool.usage
                                  ? '已覆盖内置说明'
                                  : '暂无使用指导'}
                            </span>
                            {isBuiltinTool ? (
                              <button
                                type="button"
                                className="text-action accent"
                                onClick={() => openGuidanceEditorFromCatalog(tool)}
                              >
                                编辑使用指导 →
                              </button>
                            ) : null}
                          </div>
                        </div>
                      ) : null}
                    </li>
                  )
                })}
              </ul>

              <div className="tools-pager">
                <span className="tools-pager-info">
                  第 {pageStart + 1}–{Math.min(pageStart + PAGE_SIZE, flat.length)} 项，共{' '}
                  {flat.length} 个已加载工具
                </span>
                {pageCount > 1 ? (
                  <nav className="tools-pager-nav" aria-label="页码">
                    <button
                      type="button"
                      className="pager-link"
                      disabled={safePage <= 0}
                      onClick={() => setPage(Math.max(0, safePage - 1))}
                    >
                      ‹ 上一页
                    </button>
                    {pageTokens.map((token, idx) =>
                      token === 'ellipsis' ? (
                        <span key={`e-${idx}`} className="pager-ellipsis" aria-hidden>
                          …
                        </span>
                      ) : (
                        <button
                          key={token}
                          type="button"
                          className={token === safePage ? 'pager-num on' : 'pager-num'}
                          aria-current={token === safePage ? 'page' : undefined}
                          onClick={() => setPage(token)}
                        >
                          {token + 1}
                        </button>
                      ),
                    )}
                    <button
                      type="button"
                      className="pager-link"
                      disabled={safePage >= pageCount - 1}
                      onClick={() => setPage(Math.min(pageCount - 1, safePage + 1))}
                    >
                      下一页 ›
                    </button>
                  </nav>
                ) : null}
              </div>
            </>
          )}
        </div>
      ) : null}

      {activeTab === 'guidance' ? (
        <div className="tools-view">
          <div className="guidance-top-row">
            <span className="settings-row-note">
              {liveNote
                ? '等待 TUI host'
                : `${coverage.withGuidance}/${coverage.total} 有指导${
                    coverage.missing.length > 0 ? ` · 缺 ${coverage.missing.length}` : ''
                  }${overrideCount > 0 ? ` · ${overrideCount} 个已自定义` : ''}`}
            </span>
            <div className="guidance-top-right">
              <label className="inline-search tools-inline-search">
                <svg width="13" height="13" viewBox="0 0 14 14" aria-hidden>
                  <circle
                    cx="6"
                    cy="6"
                    r="4.25"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.4"
                  />
                  <path
                    d="M9.2 9.2 12 12"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinecap="round"
                  />
                </svg>
                <input
                  type="search"
                  value={query}
                  placeholder="筛选工具指导…"
                  aria-label="筛选工具指导"
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>
              <button
                type="button"
                className="text-action accent"
                aria-pressed={showAllGuide}
                onClick={() => setShowAllGuide((value) => !value)}
              >
                {showAllGuide
                  ? `只看缺指导${coverage.missing.length ? ` (${coverage.missing.length})` : ''}`
                  : `显示全部指导 (${guidanceRows.length})`}
              </button>
            </div>
          </div>

          {editNote ? (
            <p
              className={
                editNote.err ? 'settings-row-note guide-note err' : 'settings-row-note guide-note'
              }
            >
              {editNote.text}
            </p>
          ) : null}

          {liveNote ? (
            <p className="settings-row-note models-empty">{liveNote}</p>
          ) : guidanceRows.length === 0 ? (
            <p className="settings-row-note models-empty">
              {catalog.length === 0 ? '宿主没有返回任何工具。' : '没有匹配的工具。'}
            </p>
          ) : guideRows.length === 0 ? (
            <div className="guidance-empty-ok">
              <i className="dot on" aria-hidden />
              <span>当前筛选下全部内置工具均已覆盖使用指导。</span>
              <button
                type="button"
                className="text-action accent"
                onClick={() => setShowAllGuide(true)}
              >
                查看全部 {guidanceRows.length} 条 →
              </button>
            </div>
          ) : (
            <>
              {editing && !isEditingVisible(editing.name, guideRows) ? (
                <div className="guide-orphan">
                  <span>
                    正在编辑 <code>{editing.name}</code>，当前筛选下不可见；草稿已保留。
                  </span>
                  <button
                    type="button"
                    className="text-action accent"
                    onClick={() => {
                      setQuery('')
                      setCategory('all')
                      setShowAllGuide(true)
                      setPage(0)
                    }}
                  >
                    清除筛选
                  </button>
                </div>
              ) : null}

              <ul className="guide-list">
                {guideRows.map((tool) => {
                  const isEditing = editing?.name === tool.name
                  return (
                    <li
                      key={tool.name}
                      className={[
                        'guide-row',
                        tool.usage ? '' : 'missing',
                        isEditing ? 'editing' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                    >
                      <div className="guide-head">
                        <code className="guide-name">{tool.name}</code>
                        <span className="guide-meta-tag">{categoryLabel(tool.category)}</span>
                        {tool.overridden ? (
                          <span className="guide-meta-tag ok">· 已自定义</span>
                        ) : null}
                        {tool.usage ? null : <span className="guide-meta-tag warn">· 缺指导</span>}
                        {isEditing ? null : (
                          <span className="guide-head-actions">
                            {tool.overridden ? (
                              <button
                                type="button"
                                className="text-action muted"
                                disabled={editBusy !== null}
                                onClick={() => void restoreDefault(tool.name)}
                              >
                                恢复默认
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className="text-action accent"
                              onClick={() => startEdit(tool)}
                            >
                              {tool.usage ? '编辑' : '补写'}
                            </button>
                          </span>
                        )}
                      </div>

                      {isEditing && editing ? (
                        <div className="guide-editor">
                          <textarea
                            className="guide-editor-input"
                            value={editing.draft}
                            rows={4}
                            maxLength={MAX_GUIDANCE_CHARS}
                            aria-label={`${tool.name} 的工具指导`}
                            placeholder="写清楚什么时候该用这个工具、什么时候不该用；别重复它做什么。"
                            onChange={(event) =>
                              setEditing({ name: tool.name, draft: event.target.value })
                            }
                          />
                          <div className="guide-editor-actions">
                            <button
                              type="button"
                              className="btn solid"
                              disabled={editBusy !== null || !draftDirty(editing.draft, tool.usage)}
                              onClick={() => void saveEdit()}
                            >
                              {editBusy === 'save' ? '保存中…' : '保存'}
                            </button>
                            <button
                              type="button"
                              className="text-action accent"
                              disabled={editBusy !== null || !canPolish(editing.draft)}
                              onClick={() => void polishEdit()}
                            >
                              {editBusy === 'polish' ? '润色中…' : '✦ AI 润色'}
                            </button>
                            <button
                              type="button"
                              className="text-action muted"
                              disabled={editBusy !== null}
                              onClick={cancelEdit}
                            >
                              取消
                            </button>
                            <span className="guide-editor-count">
                              {editing.draft.trim().length}/{MAX_GUIDANCE_CHARS}
                            </span>
                          </div>
                        </div>
                      ) : (
                        <>
                          <p className="guide-text">{tool.usage || '没有 usage'}</p>
                          {tool.overridden ? (
                            <p className="guide-text guide-default">
                              默认：{tool.usageDefault?.trim() || '（原本没有）'}
                            </p>
                          ) : null}
                        </>
                      )}
                    </li>
                  )
                })}
              </ul>
            </>
          )}
        </div>
      ) : null}

      {activeTab === 'permissions' ? (
        <div className="tools-view tools-perm-view">
          <div className="policy-quiet-line">
            <span className="policy-quiet-copy">
              <i className="dot on" aria-hidden />
              <span>
                默认免普通命令人工审批；删除系统根目录与关键位置由内核硬编码拦截，下方可按需补充自定义黑名单。
              </span>
            </span>
          </div>
          {policy}
        </div>
      ) : null}
    </section>
  )
}
