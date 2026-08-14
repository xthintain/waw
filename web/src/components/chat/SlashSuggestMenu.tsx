import type { SlashSuggestItem } from '../../lib/slash/types'

export function SlashSuggestMenu({
  items,
  selectedIndex,
  onSelect,
  anchorPrefix,
}: {
  items: SlashSuggestItem[]
  selectedIndex: number
  onSelect: (item: SlashSuggestItem) => void
  anchorPrefix: string
}) {
  if (items.length === 0) return null

  return (
    <div
      className="absolute bottom-full left-0 z-20 mb-1 max-h-52 w-full min-w-[16rem] overflow-auto rounded-xl border border-[var(--color-line)] bg-white py-1 shadow-[var(--shadow-raised)]"
      role="listbox"
      aria-label={`${anchorPrefix} 命令补全`}
    >
      {items.map((item, i) => (
        <button
          key={item.id}
          type="button"
          role="option"
          aria-selected={i === selectedIndex}
          className={
            i === selectedIndex
              ? 'flex w-full items-start gap-2 bg-gray-100 px-3 py-2 text-left text-sm'
              : 'flex w-full items-start gap-2 px-3 py-2 text-left text-sm hover:bg-gray-50'
          }
          onMouseDown={(e) => {
            e.preventDefault()
            onSelect(item)
          }}
        >
          <span className="shrink-0 font-mono font-medium text-amber-700">{item.label}</span>
          <span className="min-w-0 flex-1 truncate text-gray-500">{item.description}</span>
          {!item.implemented && <span className="shrink-0 text-xs text-amber-600">预装</span>}
        </button>
      ))}
      <div className="border-t px-3 py-1 text-[10px] text-gray-400">
        ↑↓ 选择 · Tab 补全 · {anchorPrefix === '@' ? '@路径' : `${anchorPrefix}命令`}
      </div>
    </div>
  )
}
