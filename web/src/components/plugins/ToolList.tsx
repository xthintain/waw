import { useMemo, useState } from 'react'
import type { PluginHubEntry } from '@waw/shared-types'

export function ToolList({ tools }: { tools: PluginHubEntry['tools'] }) {
  const [query, setQuery] = useState('')

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return tools
    return tools.filter((tool) => {
      const name = tool.name.toLowerCase()
      const desc = (tool.description ?? '').toLowerCase()
      return name.includes(q) || desc.includes(q)
    })
  }, [tools, query])

  if (tools.length === 0) {
    return <p className="text-sm text-[var(--color-ink-muted)]">暂无已注册工具</p>
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-[var(--color-ink-muted)]">
          共 {tools.length} 个{query.trim() ? ` · 匹配 ${filtered.length}` : ''}
        </p>
        {tools.length > 8 ? (
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索工具名 / 说明"
            className="ui-field !mt-0 max-w-xs !py-1.5 text-xs"
          />
        ) : null}
      </div>

      <div className="overflow-hidden rounded-xl border border-[var(--color-line)] bg-white">
        <div className="max-h-[min(60vh,32rem)] overflow-auto">
          <table className="min-w-full text-left text-sm">
            <thead className="sticky top-0 z-[1] bg-[var(--color-panel)] text-xs text-[var(--color-ink-muted)] shadow-[0_1px_0_var(--color-line)]">
              <tr>
                <th className="w-[38%] px-3 py-2.5 font-medium">工具名</th>
                <th className="px-3 py-2.5 font-medium">说明</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr>
                  <td
                    colSpan={2}
                    className="px-3 py-8 text-center text-sm text-[var(--color-ink-muted)]"
                  >
                    无匹配工具
                  </td>
                </tr>
              ) : (
                filtered.map((tool) => (
                  <tr
                    key={tool.name}
                    className="border-t border-[var(--color-line)] align-top hover:bg-[var(--color-panel)]/50"
                  >
                    <td className="px-3 py-2.5 font-mono text-[13px] text-[var(--color-ink)]">
                      {tool.name}
                    </td>
                    <td className="px-3 py-2.5 text-[13px] leading-relaxed text-[var(--color-ink)]">
                      {tool.description?.trim() || '—'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
