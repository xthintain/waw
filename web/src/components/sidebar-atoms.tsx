export function IconBtn({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string
  onClick: (e: React.MouseEvent) => void
  disabled?: boolean
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="inline-flex h-7 w-7 items-center justify-center rounded text-gray-600 hover:bg-gray-200 disabled:opacity-40"
    >
      {children}
    </button>
  )
}

/** 运行态指示点：running=绿闪 / done=灰 / interrupted=红。 */
export function RunDot({ state }: { state: string | null }) {
  if (!state) return null
  const cls =
    state === 'running'
      ? 'bg-[var(--color-ok)] animate-pulse'
      : state === 'interrupted'
        ? 'bg-[var(--color-danger)]'
        : 'bg-[var(--color-ink-muted)]'
  const title = state === 'running' ? '正在运行' : state === 'interrupted' ? '已中断' : '已结束'
  return (
    <span
      className={`mr-2 ml-1 inline-block h-2 w-2 shrink-0 rounded-full ${cls}`}
      title={title}
      aria-label={title}
    />
  )
}

/** 会话运行态：只订阅 nonce（number 稳定引用），内部经 getState() 读最新 map，避免深比较重渲染。 */

export function SectionToggle({
  label,
  expanded,
  onToggle,
  count,
}: {
  label: string
  expanded: boolean
  onToggle: () => void
  count?: number
}) {
  return (
    <button
      type="button"
      className="ui-accordion-trigger rounded-md px-2 py-1.5 text-xs text-[var(--color-ink-muted)] hover:text-[var(--color-ink)]"
      onClick={onToggle}
      aria-expanded={expanded}
    >
      <span>
        {label}
        {typeof count === 'number' ? <span className="ml-1 text-gray-400">({count})</span> : null}
      </span>
      <svg
        viewBox="0 0 24 24"
        className={`h-3.5 w-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`}
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
      >
        <path d="M6 9l6 6 6-6" />
      </svg>
    </button>
  )
}
