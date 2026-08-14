import { useMemo, useState } from 'react'
import { categoryVisual } from './category-style'
import type { CanvasNodeDef } from './types'

export type NodePaletteProps = {
  defs: CanvasNodeDef[]
  disabled?: boolean
  onAddNode: (classType: string) => void
}

export function NodePalette({ defs, disabled, onAddNode }: NodePaletteProps): JSX.Element {
  const [query, setQuery] = useState('')

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase()
    const filtered = defs.filter((def) => {
      if (!q) return true
      return (
        def.classType.toLowerCase().includes(q) ||
        def.displayName.toLowerCase().includes(q) ||
        def.category.toLowerCase().includes(q) ||
        def.description.toLowerCase().includes(q)
      )
    })

    const byCategory = new Map<string, CanvasNodeDef[]>()
    for (const def of filtered) {
      const category = def.category.trim() || '其他'
      const list = byCategory.get(category) ?? []
      list.push(def)
      byCategory.set(category, list)
    }

    return [...byCategory.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([category, nodes]) => ({
        category,
        visual: categoryVisual(category),
        nodes: nodes.slice().sort((a, b) => a.displayName.localeCompare(b.displayName)),
      }))
  }, [defs, query])

  return (
    <aside className="flex h-full min-h-0 w-60 shrink-0 flex-col border-r border-[var(--color-line)] bg-[var(--color-panel)]/60">
      <div className="shrink-0 border-b border-[var(--color-line)] px-3 py-2.5">
        <div className="text-xs font-semibold tracking-wide text-[var(--color-ink)]">节点库</div>
        <p className="mt-0.5 text-[11px] leading-snug text-[var(--color-ink-muted)]">
          点击卡片添加到画布中心
        </p>
        <input
          type="search"
          className="ui-field mt-2 !py-1.5 text-xs"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索名称 / 类型 / 分类…"
          aria-label="搜索节点"
          disabled={disabled}
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {groups.length === 0 ? (
          <p className="px-1 py-6 text-center text-xs text-[var(--color-ink-muted)]">无匹配节点</p>
        ) : (
          groups.map((group) => (
            <section key={group.category} className="mb-3.5">
              <header className="mb-1.5 flex items-center gap-1.5 px-1">
                <span
                  className="inline-flex h-5 min-w-5 items-center justify-center rounded-md px-1 text-[10px] font-semibold text-white"
                  style={{ backgroundColor: group.visual.accent }}
                  aria-hidden
                >
                  {group.visual.glyph}
                </span>
                <span className="text-[11px] font-semibold text-[var(--color-ink)]">
                  {group.visual.label}
                </span>
                <span className="text-[10px] text-[var(--color-ink-muted)]">
                  {group.nodes.length}
                </span>
              </header>

              <ul className="space-y-1.5">
                {group.nodes.map((def) => {
                  const visual = categoryVisual(def.category)
                  const inCount = def.inputs.length
                  const outCount = def.outputs.length
                  return (
                    <li key={def.classType}>
                      <button
                        type="button"
                        disabled={disabled}
                        title={def.description || def.classType}
                        className="group relative w-full overflow-hidden rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] px-2.5 py-2 text-left shadow-[0_1px_0_rgb(31_22_18_/0.04)] transition hover:-translate-y-px hover:border-[var(--color-line-strong)] hover:shadow-[0_6px_16px_rgb(31_22_18_/0.08)] active:translate-y-0 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:translate-y-0 disabled:hover:shadow-none"
                        onClick={() => onAddNode(def.classType)}
                      >
                        <span
                          className="absolute inset-y-0 left-0 w-1"
                          style={{ backgroundColor: visual.accent }}
                          aria-hidden
                        />
                        <div className="flex items-start gap-2 pl-1">
                          <span
                            className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[11px] font-semibold"
                            style={{ backgroundColor: visual.soft, color: visual.accent }}
                            aria-hidden
                          >
                            {visual.glyph}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[12px] font-semibold leading-tight text-[var(--color-ink)]">
                              {def.displayName}
                            </div>
                            <div className="mt-0.5 truncate font-mono text-[10px] text-[var(--color-ink-muted)]">
                              {def.classType}
                            </div>
                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--color-ink-muted)]">
                              <span className="rounded-md bg-[var(--color-panel)] px-1.5 py-0.5">
                                入 {inCount}
                              </span>
                              <span className="rounded-md bg-[var(--color-panel)] px-1.5 py-0.5">
                                出 {outCount}
                              </span>
                              <span className="ml-auto opacity-0 transition group-hover:opacity-100 group-focus-visible:opacity-100">
                                + 添加
                              </span>
                            </div>
                          </div>
                        </div>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </section>
          ))
        )}
      </div>
    </aside>
  )
}
