import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { isTuiHostConnected, probeTuiHost, tuiFetchTools } from '../../agent/tui-bridge'
import type { TuiToolEntry } from '../../agent/tui-types'
import { BUILTIN_TOOLS, TOOL_CATEGORY_ORDER, categoryLabel } from '../../tools/catalog'
import type { BuiltinToolEntry } from '../../tools/types'
import { guidanceCoverage, orderGuidance, type ToolGuidanceRow } from '../../settings/tool-guidance'
import { ThemeSelect } from './ThemeSelect'

const PAGE_SIZE = 12

type Props = {
  /** 权限策略行（Shell / 浏览器等），由 Settings 传入 FieldRow */
  policy: ReactNode
}

type CatalogRow = BuiltinToolEntry & {
  kind: string
  state: string
  liveDesc: string
  /** The definition's usage note, empty when it has none. */
  usage: string
  /** `builtin` / `plugin` / `mcp`; empty when the definition did not say. */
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
    source: live.source ?? '',
  }
}

export function ToolsPanel({ policy }: Props) {
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<string>('all')
  const [page, setPage] = useState(0)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [liveTools, setLiveTools] = useState<TuiToolEntry[]>([])
  const [liveNote, setLiveNote] = useState('')
  /** The guidance audit opens on the gaps; the full list is one click away. */
  const [showAllGuide, setShowAllGuide] = useState(false)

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

  const metaByName = useMemo(() => {
    const map = new Map<string, BuiltinToolEntry>()
    for (const t of BUILTIN_TOOLS) map.set(t.name, t)
    return map
  }, [])

  /** Host /tools is the sole inventory truth. */
  const catalog = useMemo(
    () => liveTools.map((t) => toCatalogRow(t, metaByName.get(t.name))),
    [liveTools, metaByName],
  )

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
  const pageTools = flat.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE)
  const pageGroups = useMemo(() => groupByCategory(pageTools), [pageTools])

  // The guidance audit follows the same search and category filters as the
  // catalog above it — one query box, one answer. Only built-in tools are
  // counted: MCP servers, skill books and plugin tools are not definitions of
  // ours, and their "missing" usage note is not something this program can fix.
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
          })),
      ),
    [flat],
  )
  const coverage = useMemo(() => guidanceCoverage(guidanceRows), [guidanceRows])
  const guideRows = showAllGuide ? guidanceRows : coverage.missing

  const categoryOptions = [
    { value: 'all', label: `全部 · ${catalog.length}` },
    ...TOOL_CATEGORY_ORDER.map((id) => {
      const count = catalog.filter((tool) => tool.category === id).length
      return { value: id, label: `${categoryLabel(id)} · ${count}` }
    }).filter((opt) => !opt.label.endsWith(' · 0')),
  ]

  return (
    <section className="settings-section tools-panel">
      <div className="models-head">
        <div>
          <h3>工具与权限</h3>
          <p className="settings-row-note">
            目录来自 TUI host <code>GET /tools</code>
            （desktop 专有模式全量注册）。未写入黑名单的工具直接执行。
          </p>
        </div>
      </div>

      <div className="models-box">
        <div className="models-box-head">
          <strong>权限策略</strong>
          <span className="settings-row-note">本地偏好</span>
        </div>
        {policy}
      </div>

      <div className="models-box">
        <div className="models-box-head">
          <strong>运行时工具目录</strong>
          <span className="settings-row-note">
            {liveNote ||
              `${catalog.length} 个已接线 · 每页 ${PAGE_SIZE}${
                flat.length > 0 ? ` · ${safePage + 1}/${pageCount}` : ''
              }${query.trim() ? ` · ${flat.length} 个结果` : ''}`}
          </span>
        </div>

        <div className="tools-toolbar">
          <div className="catalog-search tools-search">
            <svg
              className="catalog-search-icon"
              width="14"
              height="14"
              viewBox="0 0 14 14"
              aria-hidden
            >
              <circle cx="6" cy="6" r="4.25" fill="none" stroke="currentColor" strokeWidth="1.4" />
              <path
                d="M9.2 9.2 12 12"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
            </svg>
            <input
              className="theme-field catalog-search-input"
              type="search"
              value={query}
              placeholder="搜索工具名、说明或分类…"
              aria-label="搜索运行时工具"
              onChange={(event) => {
                setQuery(event.target.value)
                setPage(0)
              }}
            />
            {query.trim() ? (
              <button
                type="button"
                className="catalog-search-clear"
                aria-label="清除搜索"
                onClick={() => {
                  setQuery('')
                  setPage(0)
                }}
              >
                清除
              </button>
            ) : null}
          </div>
          <ThemeSelect
            value={category}
            ariaLabel="工具分类"
            options={categoryOptions}
            onChange={(value) => {
              setCategory(value)
              setPage(0)
            }}
          />
        </div>

        {liveNote ? (
          <p className="settings-row-note models-empty">{liveNote}</p>
        ) : flat.length === 0 ? (
          <p className="settings-row-note models-empty">没有匹配的工具。</p>
        ) : (
          <div className="tools-stack">
            {pageGroups.map((group) => (
              <div key={group.id} className="tools-group">
                <div className="catalog-group-label">
                  {group.label}
                  <span className="tools-group-count">{group.tools.length}</span>
                </div>
                {group.tools.map((tool) => {
                  const open = expanded === tool.name
                  return (
                    <article
                      key={tool.name}
                      className={open ? 'tool-card on' : 'tool-card'}
                      data-wired="1"
                    >
                      <button
                        type="button"
                        className="tool-card-main"
                        aria-expanded={open}
                        onClick={() =>
                          setExpanded((current) => (current === tool.name ? null : tool.name))
                        }
                      >
                        <div className="tool-card-title">
                          <strong className="tool-card-name">{tool.displayName}</strong>
                          <i className="chip">{categoryLabel(tool.category)}</i>
                          <i className="chip ok">{tool.state || 'loaded'}</i>
                        </div>
                        <p className="tool-card-summary">{tool.summary}</p>
                        <p className="tool-card-canonical">{tool.name}</p>
                      </button>
                      {open ? (
                        <div className="tool-card-detail">
                          <p>{tool.description || tool.liveDesc || '—'}</p>
                          <ul className="tool-card-meta">
                            <li>
                              <span>分类</span>
                              <span>{categoryLabel(tool.category)}</span>
                            </li>
                            <li>
                              <span>来源</span>
                              <span>{tool.kind}</span>
                            </li>
                            <li>
                              <span>状态</span>
                              <span>{tool.state}</span>
                            </li>
                          </ul>
                        </div>
                      ) : null}
                    </article>
                  )
                })}
              </div>
            ))}
          </div>
        )}

        {flat.length > 0 && pageCount > 1 ? (
          <div className="catalog-pager">
            <button
              type="button"
              className="btn ghost"
              disabled={safePage <= 0}
              onClick={() => setPage(Math.max(0, safePage - 1))}
            >
              上一页
            </button>
            <span className="catalog-pager-dots" aria-label="页码">
              {Array.from({ length: pageCount }, (_, pageIndex) => (
                <button
                  key={pageIndex}
                  type="button"
                  className={pageIndex === safePage ? 'on' : undefined}
                  aria-current={pageIndex === safePage ? 'page' : undefined}
                  onClick={() => setPage(pageIndex)}
                >
                  {pageIndex + 1}
                </button>
              ))}
            </span>
            <button
              type="button"
              className="btn ghost"
              disabled={safePage >= pageCount - 1}
              onClick={() => setPage(Math.min(pageCount - 1, safePage + 1))}
            >
              下一页
            </button>
          </div>
        ) : null}
      </div>

      <div className="models-box">
        <div className="models-box-head">
          <strong>内置指导 Skill</strong>
          <span className="settings-row-note">
            {liveNote
              ? '等待 TUI host'
              : `${coverage.withGuidance}/${coverage.total} 有指导${
                  coverage.missing.length > 0 ? ` · 缺 ${coverage.missing.length}` : ''
                }`}
          </span>
        </div>
        <p className="settings-row-note">
          每个内置工具 definition 里的「用法」——模型据此决定何时调用。缺指导的工具只剩
          description，选工具时只能靠猜。
        </p>

        {liveNote ? (
          <p className="settings-row-note models-empty">{liveNote}</p>
        ) : guidanceRows.length === 0 ? (
          <p className="settings-row-note models-empty">
            {catalog.length === 0 ? '宿主没有返回任何工具。' : '没有匹配的工具。'}
          </p>
        ) : (
          <>
            {guideRows.length > 0 ? (
              <ul className="guide-list">
                {guideRows.map((tool) => (
                  <li key={tool.name} className={tool.usage ? 'guide-row' : 'guide-row missing'}>
                    <div className="guide-head">
                      <code className="guide-name">{tool.name}</code>
                      <i className="chip">{categoryLabel(tool.category)}</i>
                      {tool.usage ? null : <i className="chip warn">缺指导</i>}
                    </div>
                    <p className="guide-text">
                      {tool.usage || `没有 usage；模型只能看到 description：${tool.summary || '—'}`}
                    </p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="settings-row-note">全部工具都有指导。</p>
            )}
            <div className="guide-actions">
              <button
                type="button"
                className="btn ghost"
                aria-pressed={showAllGuide}
                onClick={() => setShowAllGuide((value) => !value)}
              >
                {showAllGuide
                  ? `只看缺指导${coverage.missing.length ? ` · ${coverage.missing.length}` : ''}`
                  : `显示全部指导 · ${guidanceRows.length}`}
              </button>
            </div>
          </>
        )}
      </div>

      <p className="settings-row-note">
        MCP / Skill 扩展工具在「插件」分节管理；需经 tool::search → tool::load
        后才会进入本轮可调用列表。
      </p>
    </section>
  )
}

function groupByCategory(tools: CatalogRow[]) {
  const map = new Map<string, CatalogRow[]>()
  for (const tool of tools) {
    const list = map.get(tool.category) ?? []
    list.push(tool)
    map.set(tool.category, list)
  }
  return TOOL_CATEGORY_ORDER.filter((id) => map.has(id)).map((id) => ({
    id,
    label: categoryLabel(id),
    tools: map.get(id) ?? [],
  }))
}
